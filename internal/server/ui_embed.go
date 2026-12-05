//go:build embed_ui

package server

import (
	"embed"
	"io/fs"
)

//go:embed all:dist
var uiFS embed.FS

func embeddedUI() fs.FS {
	sub, err := fs.Sub(uiFS, "dist")
	if err != nil {
		panic(err)
	}
	return sub
}
