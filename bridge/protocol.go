package main

import (
	"bufio"
	"bytes"
	"encoding/base64"
	"errors"
	"io"
)

var errTooBig = errors.New("frame exceeds size limit")

// readFrame reads one NDJSON line, rejecting frames larger than limit
// without buffering the whole oversized frame.
func readFrame(br *bufio.Reader, limit int) ([]byte, error) {
	var buf []byte
	for {
		frag, isPrefix, err := br.ReadLine()
		if err != nil {
			if len(buf) > 0 && err == io.EOF {
				return buf, nil // tolerate missing trailing newline
			}
			return nil, err
		}
		if len(buf)+len(frag) > limit {
			// Drain the rest of the oversized line so the stream resyncs.
			for isPrefix {
				_, isPrefix, err = br.ReadLine()
				if err != nil {
					return nil, err
				}
			}
			return nil, errTooBig
		}
		buf = append(buf, frag...)
		if !isPrefix {
			return buf, nil
		}
	}
}

func encodeB64(b []byte) string { return base64.StdEncoding.EncodeToString(b) }

func decodeB64(s string) ([]byte, error) { return base64.StdEncoding.DecodeString(s) }

// trimFrame strips a trailing CR (tolerate CRLF writers).
func trimFrame(line []byte) []byte { return bytes.TrimRight(line, "\r") }
