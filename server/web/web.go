// Package web embeds the built web app. Run `npm run build` in /web first.
package web

import "embed"

//go:embed all:dist
var Dist embed.FS
