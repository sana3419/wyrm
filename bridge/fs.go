package main

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
)

func fileInfoJSON(fi os.FileInfo) map[string]any {
	return map[string]any{
		"name":      fi.Name(),
		"size":      fi.Size(),
		"mode":      uint32(fi.Mode().Perm()),
		"isDir":     fi.IsDir(),
		"isFile":    fi.Mode().IsRegular(),
		"isSymlink": fi.Mode()&os.ModeSymlink != 0,
		"mtime":     fi.ModTime().UnixMilli(),
		"nlink":     nlinkOf(fi),
	}
}

// fsChmod sets permission bits. On windows it is a no-op success: the
// permission model differs and os.Chmod only toggles the read-only flag.
func fsChmod(p paramObj) (any, error) {
	path, err := p.reqStr("path")
	if err != nil {
		return nil, err
	}
	mode, ok := p.integer("mode")
	if !ok || mode < 0 || mode > 0o7777 {
		return nil, einval("mode must be an integer permission bitmask (0..0o7777)")
	}
	if err := os.Chmod(path, os.FileMode(mode)); err != nil {
		return nil, mapError(err)
	}
	return map[string]any{"chmod": true, "mode": mode}, nil
}

func fsStat(p paramObj) (any, error) {
	path, err := p.reqStr("path")
	if err != nil {
		return nil, err
	}
	var fi os.FileInfo
	if p.boolean("lstat") {
		fi, err = os.Lstat(path)
	} else {
		fi, err = os.Stat(path)
	}
	if err != nil {
		return nil, mapError(err)
	}
	out := fileInfoJSON(fi)
	out["path"] = path
	if fi.Mode()&os.ModeSymlink != 0 {
		if target, err := os.Readlink(path); err == nil {
			out["linkTarget"] = target
		}
	}
	return out, nil
}

func (s *server) fsRead(p paramObj, owner string) (any, error) {
	path, err := p.reqStr("path")
	if err != nil {
		return nil, err
	}
	offset, _ := p.integer("offset")
	if offset < 0 {
		return nil, einval("offset must be >= 0")
	}
	length := int64(maxChunk)
	if l, ok := p.integer("length"); ok {
		if l < 0 {
			return nil, einval("length must be >= 0")
		}
		if l > maxChunk {
			return nil, ef("ETOOBIG", "length exceeds %d bytes", maxChunk)
		}
		length = l
	}
	ctx, done := s.registerXfer(owner)
	defer done()
	if err := ctx.Err(); err != nil {
		return nil, mapError(err)
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, mapError(err)
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil {
		return nil, mapError(err)
	}
	if fi.IsDir() {
		return nil, einval("cannot read a directory: %s", path)
	}
	size := fi.Size()
	if offset > size {
		return nil, einval("offset %d beyond file size %d", offset, size)
	}
	buf := make([]byte, length)
	n, err := f.ReadAt(buf, offset)
	if err != nil && err != io.EOF {
		return nil, mapError(err)
	}
	if err := ctx.Err(); err != nil {
		return nil, mapError(err)
	}
	return map[string]any{
		"data": encodeB64(buf[:n]),
		"eof":  offset+int64(n) >= size,
		"size": size,
	}, nil
}

func (s *server) fsWrite(p paramObj, owner string) (any, error) {
	path, err := p.reqStr("path")
	if err != nil {
		return nil, err
	}
	data, err := p.bytes("data")
	if err != nil {
		return nil, err
	}
	if len(data) > maxChunk {
		return nil, ef("ETOOBIG", "data exceeds %d bytes", maxChunk)
	}
	mode := p.str("mode")
	switch mode {
	case "", "overwrite":
		mode = "overwrite"
	case "create", "append":
	default:
		return nil, einval("invalid mode: %s", mode)
	}
	ctx, done := s.registerXfer(owner)
	defer done()
	if err := ctx.Err(); err != nil {
		return nil, mapError(err)
	}
	if p.boolean("mkdirp") {
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			return nil, mapError(err)
		}
	}
	if mode == "create" {
		if _, err := os.Lstat(path); err == nil {
			return nil, ef("EEXIST", "file exists: %s", path)
		} else if !errors.Is(err, os.ErrNotExist) {
			return nil, mapError(err)
		}
	}
	if p.boolean("atomic") {
		n, err := atomicWrite(path, data, mode)
		if err != nil {
			return nil, mapError(err)
		}
		return map[string]any{"written": n, "atomic": true}, nil
	}
	flags := os.O_WRONLY
	switch mode {
	case "create":
		flags |= os.O_CREATE | os.O_EXCL
	case "overwrite":
		flags |= os.O_CREATE // truncate only for whole-file writes (no offset)
		if _, hasOffset := p["offset"]; !hasOffset {
			flags |= os.O_TRUNC
		}
	case "append":
		flags |= os.O_CREATE | os.O_APPEND
	}
	f, err := os.OpenFile(path, flags, 0o644)
	if err != nil {
		return nil, mapError(err)
	}
	defer f.Close()
	var n int
	if off, ok := p.integer("offset"); ok && mode != "append" {
		if off < 0 {
			return nil, einval("offset must be >= 0")
		}
		n, err = f.WriteAt(data, off)
	} else {
		n, err = f.Write(data)
	}
	if err != nil {
		return nil, mapError(err)
	}
	return map[string]any{"written": n}, nil
}

// atomicWrite writes to a temp file in the same directory then renames.
// append mode copies the existing content first so the rename is complete.
func atomicWrite(path string, data []byte, mode string) (int, error) {
	dir := filepath.Dir(path)
	perm := os.FileMode(0o644)
	if fi, err := os.Stat(path); err == nil {
		perm = fi.Mode().Perm()
	}
	tmp, err := os.CreateTemp(dir, ".wyrm-bridge-*")
	if err != nil {
		return 0, err
	}
	tmpName := tmp.Name()
	defer os.Remove(tmpName) // no-op after successful rename
	cleanup := func() { tmp.Close(); os.Remove(tmpName) }
	if mode == "append" {
		if src, err := os.Open(path); err == nil {
			if _, err := io.Copy(tmp, src); err != nil {
				src.Close()
				cleanup()
				return 0, err
			}
			src.Close()
		} else if !errors.Is(err, os.ErrNotExist) {
			cleanup()
			return 0, err
		}
	}
	n, err := tmp.Write(data)
	if err != nil {
		cleanup()
		return 0, err
	}
	if err := tmp.Chmod(perm); err != nil {
		cleanup()
		return 0, err
	}
	if err := tmp.Close(); err != nil {
		return 0, err
	}
	if err := os.Rename(tmpName, path); err != nil {
		return 0, err
	}
	return n, nil
}

func fsList(p paramObj) (any, error) {
	path, err := p.reqStr("path")
	if err != nil {
		return nil, err
	}
	entries, err := os.ReadDir(path)
	if err != nil {
		return nil, mapError(err)
	}
	showHidden := p.boolean("showHidden")
	list := make([]map[string]any, 0, len(entries))
	truncated := false
	for _, de := range entries {
		if !showHidden && strings.HasPrefix(de.Name(), ".") {
			continue
		}
		if len(list) >= 5000 {
			truncated = true
			break
		}
		fi, err := de.Info()
		if err != nil {
			continue // raced removal
		}
		item := fileInfoJSON(fi)
		item["isSymlink"] = de.Type()&os.ModeSymlink != 0
		list = append(list, item)
	}
	return map[string]any{"entries": list, "truncated": truncated}, nil
}

func fsMkdir(p paramObj) (any, error) {
	path, err := p.reqStr("path")
	if err != nil {
		return nil, err
	}
	if p.boolean("recursive") {
		err = os.MkdirAll(path, 0o755)
	} else {
		err = os.Mkdir(path, 0o755)
	}
	if err != nil {
		return nil, mapError(err)
	}
	return map[string]any{"created": true}, nil
}

func fsRemove(p paramObj) (any, error) {
	path, err := p.reqStr("path")
	if err != nil {
		return nil, err
	}
	if p.boolean("recursive") {
		err = os.RemoveAll(path)
	} else {
		err = os.Remove(path)
	}
	if err != nil {
		return nil, mapError(err)
	}
	return map[string]any{"removed": true}, nil
}

func fsRename(p paramObj) (any, error) {
	from, err := p.reqStr("path")
	if err != nil {
		return nil, err
	}
	to, err := p.reqStr("to")
	if err != nil {
		return nil, err
	}
	if err := os.Rename(from, to); err != nil {
		return nil, mapError(err)
	}
	return map[string]any{"renamed": true}, nil
}

func fsRealpath(p paramObj) (any, error) {
	path, err := p.reqStr("path")
	if err != nil {
		return nil, err
	}
	real, err := filepath.EvalSymlinks(path)
	if err != nil {
		return nil, mapError(err)
	}
	abs, err := filepath.Abs(real)
	if err != nil {
		return nil, mapError(err)
	}
	return map[string]any{"path": abs}, nil
}

func (s *server) fsHash(p paramObj, owner string) (any, error) {
	path, err := p.reqStr("path")
	if err != nil {
		return nil, err
	}
	ctx, done := s.registerXfer(owner)
	defer done()
	f, err := os.Open(path)
	if err != nil {
		return nil, mapError(err)
	}
	defer f.Close()
	h := sha256.New()
	buf := make([]byte, 128<<10)
	var size int64
	for {
		if err := ctx.Err(); err != nil {
			return nil, mapError(err)
		}
		n, err := f.Read(buf)
		if n > 0 {
			h.Write(buf[:n])
			size += int64(n)
		}
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, mapError(err)
		}
	}
	return map[string]any{"sha256": hex.EncodeToString(h.Sum(nil)), "size": size}, nil
}

func fsCopy(p paramObj) (any, error) {
	from, err := p.reqStr("path")
	if err != nil {
		return nil, err
	}
	to, err := p.reqStr("to")
	if err != nil {
		return nil, err
	}
	fi, err := os.Lstat(from)
	if err != nil {
		return nil, mapError(err)
	}
	if fi.IsDir() {
		if !p.boolean("recursive") {
			return nil, einval("source is a directory; recursive required")
		}
		n, err := copyTree(from, to)
		if err != nil {
			return nil, mapError(err)
		}
		return map[string]any{"copied": n}, nil
	}
	if err := copyFile(from, to, fi); err != nil {
		return nil, mapError(err)
	}
	return map[string]any{"copied": 1}, nil
}

func copyFile(from, to string, fi os.FileInfo) error {
	if fi.Mode()&os.ModeSymlink != 0 {
		target, err := os.Readlink(from)
		if err != nil {
			return err
		}
		os.Remove(to)
		return os.Symlink(target, to)
	}
	if !fi.Mode().IsRegular() {
		return ef("EUNSUPPORTED", "cannot copy special file: %s", from)
	}
	src, err := os.Open(from)
	if err != nil {
		return err
	}
	defer src.Close()
	dst, err := os.OpenFile(to, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, fi.Mode().Perm())
	if err != nil {
		return err
	}
	if _, err := io.Copy(dst, src); err != nil {
		dst.Close()
		return err
	}
	return dst.Close()
}

func copyTree(from, to string) (int, error) {
	count := 0
	err := filepath.WalkDir(from, func(path string, de os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(from, path)
		if err != nil {
			return err
		}
		dest := filepath.Join(to, rel)
		fi, err := de.Info()
		if err != nil {
			return err
		}
		if de.IsDir() {
			return os.MkdirAll(dest, fi.Mode().Perm())
		}
		if err := copyFile(path, dest, fi); err != nil {
			return err
		}
		count++
		return nil
	})
	return count, err
}
