//go:build api_only

package server

import "io/fs"

func embeddedUI() fs.FS { return nil }
