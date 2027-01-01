package main

import (
	"bufio"
	"bytes"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

// ---------- glob (no third-party deps) ----------
// Supports '*' (within a segment), '?' (single char), '**/' recursive
// prefix/segments, and character classes are NOT supported (plain literals).
// A pattern without '/' matches the basename; with '/' it matches the
// slash-normalized relative path.

func globToRegexp(glob string) (*regexp.Regexp, error) {
	g := filepath.ToSlash(glob)
	var sb strings.Builder
	sb.WriteString("^")
	for i := 0; i < len(g); i++ {
		c := g[i]
		switch c {
		case '*':
			if i+1 < len(g) && g[i+1] == '*' {
				// '**/' matches zero or more directories; trailing '**' = rest.
				if i+2 < len(g) && g[i+2] == '/' {
					sb.WriteString("(?:[^/]+/)*")
					i += 2
				} else {
					sb.WriteString(".*")
					i++
				}
			} else {
				sb.WriteString("[^/]*")
			}
		case '?':
			sb.WriteString("[^/]")
		default:
			sb.WriteString(regexp.QuoteMeta(string(c)))
		}
	}
	sb.WriteString("$")
	return regexp.Compile(sb.String())
}

type globMatcher struct {
	re       *regexp.Regexp
	basename bool
}

func compileGlob(glob string) (*globMatcher, error) {
	re, err := globToRegexp(glob)
	if err != nil {
		return nil, einval("invalid glob: %v", err)
	}
	return &globMatcher{re: re, basename: !strings.Contains(filepath.ToSlash(glob), "/")}, nil
}

func (g *globMatcher) match(rel, base string) bool {
	if g.basename {
		return g.re.MatchString(base)
	}
	return g.re.MatchString(rel)
}

// ---------- tree walking ----------

var skipDirs = map[string]bool{".git": true, "node_modules": true}

// walkTree walks root, skipping .git/node_modules and never following
// directory symlinks. fn receives (absPath, relPath, DirEntry). Returning
// errStopWalk stops the walk cleanly.
var errStopWalk = os.ErrClosed

func walkTree(root string, fn func(path, rel string, de os.DirEntry) error) error {
	var rec func(dir, rel string) error
	rec = func(dir, rel string) error {
		entries, err := os.ReadDir(dir)
		if err != nil {
			if dir == root {
				return err
			}
			return nil // unreadable subdir: skip
		}
		for _, de := range entries {
			name := de.Name()
			if de.IsDir() && skipDirs[name] {
				continue
			}
			childRel := name
			if rel != "" {
				childRel = rel + "/" + name
			}
			childPath := filepath.Join(dir, name)
			if err := fn(childPath, childRel, de); err != nil {
				return err
			}
			// de.IsDir() is false for symlinks, so directory symlinks are
			// never descended into.
			if de.IsDir() {
				if err := rec(childPath, childRel); err != nil {
					return err
				}
			}
		}
		return nil
	}
	return rec(root, "")
}

func fsSearch(p paramObj) (any, error) {
	root, err := p.reqStr("path")
	if err != nil {
		return nil, err
	}
	glob := p.str("glob")
	if glob == "" {
		return nil, einval("glob is required")
	}
	matcher, err := compileGlob(glob)
	if err != nil {
		return nil, err
	}
	typeFilter := p.str("type") // "file" | "dir" | ""
	maxResults := 1000
	if m, ok := p.integer("maxResults"); ok && m > 0 {
		maxResults = int(m)
	}
	if maxResults > 5000 {
		maxResults = 5000
	}
	results := []map[string]any{}
	truncated := false
	err = walkTree(root, func(path, rel string, de os.DirEntry) error {
		isDir := de.IsDir()
		if typeFilter == "file" && isDir {
			return nil
		}
		if typeFilter == "dir" && !isDir {
			return nil
		}
		if !matcher.match(rel, de.Name()) {
			return nil
		}
		if len(results) >= maxResults {
			truncated = true
			return errStopWalk
		}
		results = append(results, map[string]any{
			"path":  path,
			"rel":   rel,
			"isDir": isDir,
		})
		return nil
	})
	if err != nil && err != errStopWalk {
		return nil, mapError(err)
	}
	return map[string]any{"results": results, "truncated": truncated}, nil
}

const (
	grepMaxFileSize  = 2 << 20 // skip files >2MB
	grepBinaryWindow = 8 << 10 // NUL check in first 8KB
	grepMaxLine      = 1 << 20
)

func fsGrep(p paramObj) (any, error) {
	root, err := p.reqStr("path")
	if err != nil {
		return nil, err
	}
	pattern := p.str("pattern")
	if pattern == "" {
		return nil, einval("pattern is required")
	}
	re, err := regexp.Compile(pattern)
	if err != nil {
		return nil, einval("invalid regexp: %v", err)
	}
	var matcher *globMatcher
	if glob := p.str("glob"); glob != "" {
		matcher, err = compileGlob(glob)
		if err != nil {
			return nil, err
		}
	}
	maxResults := 500
	if m, ok := p.integer("maxResults"); ok && m > 0 {
		maxResults = int(m)
	}
	if maxResults > 5000 {
		maxResults = 5000
	}
	contextLines := 0
	if c, ok := p.integer("context"); ok && c > 0 {
		contextLines = int(c)
		if contextLines > 20 {
			contextLines = 20
		}
	}
	results := []map[string]any{}
	truncated := false
	stop := false
	err = walkTree(root, func(path, rel string, de os.DirEntry) error {
		if de.IsDir() || !de.Type().IsRegular() {
			return nil
		}
		if matcher != nil && !matcher.match(rel, de.Name()) {
			return nil
		}
		fi, err := de.Info()
		if err != nil || fi.Size() > grepMaxFileSize {
			return nil
		}
		f, err := os.Open(path)
		if err != nil {
			return nil
		}
		defer f.Close()
		br := bufio.NewReaderSize(f, 64<<10)
		// Binary sniff: NUL byte in the first 8KB.
		head, _ := br.Peek(grepBinaryWindow)
		if bytes.IndexByte(head, 0) >= 0 {
			return nil
		}
		sc := bufio.NewScanner(br)
		sc.Buffer(make([]byte, 64<<10), grepMaxLine)
		lineNo := 0
		var ring []string // last contextLines lines for "before" context
		pendingAfter := 0
		var lastResult map[string]any
		for sc.Scan() {
			lineNo++
			line := sc.Text()
			if re.MatchString(line) {
				if len(results) >= maxResults {
					truncated = true
					stop = true
					return errStopWalk
				}
				before := append([]string(nil), ring...)
				res := map[string]any{
					"path":   path,
					"rel":    rel,
					"line":   lineNo,
					"text":   line,
					"before": before,
					"after":  []string{},
				}
				results = append(results, res)
				lastResult = res
				pendingAfter = contextLines
				ring = ring[:0]
			} else if pendingAfter > 0 && lastResult != nil {
				after := lastResult["after"].([]string)
				lastResult["after"] = append(after, line)
				pendingAfter--
			}
			if contextLines > 0 {
				ring = append(ring, line)
				if len(ring) > contextLines {
					ring = ring[1:]
				}
			}
		}
		return nil
	})
	if err != nil && err != errStopWalk {
		return nil, mapError(err)
	}
	_ = stop
	return map[string]any{"results": results, "truncated": truncated}, nil
}
