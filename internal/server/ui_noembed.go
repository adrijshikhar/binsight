//go:build !embed_ui

package server

import "io/fs"

func embeddedUI() fs.FS { return nil }
