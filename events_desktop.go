//go:build !mobile

package main

import (
	"context"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

// На десктопе события идут через Wails.
func init() {
	emitFunc = func(ctx context.Context, event string, data ...any) {
		runtime.EventsEmit(ctx, event, data...)
	}
}
