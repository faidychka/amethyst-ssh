//go:build mobile

package main

/*
#include <stdlib.h>
typedef void (*amethyst_emit_fn)(const char* event, const char* data);
static void amethyst_emit_call(amethyst_emit_fn fn, const char* e, const char* d) {
	if (fn) fn(e, d);
}
*/
import "C"

import (
	"context"
	"encoding/json"
	"sync"
	"unsafe"
)

// Мобильная точка входа: ядро собирается как C-архив (go build -buildmode=c-archive
// -tags mobile) и линкуется в Swift-плагин AmethystCore. Swift зовёт AmethystCall
// для методов и регистрирует колбэк для событий через AmethystStart.

var (
	mobileApp  *App
	mobileEmit C.amethyst_emit_fn
	mobileMu   sync.Mutex
)

//export AmethystStart
func AmethystStart(emit C.amethyst_emit_fn) {
	mobileMu.Lock()
	mobileEmit = emit
	mobileMu.Unlock()

	// События ядра уходят в нативный колбэк: имя события + JSON-массив аргументов.
	emitFunc = func(ctx context.Context, event string, data ...any) {
		payload, err := json.Marshal(data)
		if err != nil {
			return
		}
		ce := C.CString(event)
		cd := C.CString(string(payload))
		mobileMu.Lock()
		fn := mobileEmit
		mobileMu.Unlock()
		C.amethyst_emit_call(fn, ce, cd)
		C.free(unsafe.Pointer(ce))
		C.free(unsafe.Pointer(cd))
	}

	app := NewApp()
	app.startup(context.Background())
	mobileMu.Lock()
	mobileApp = app
	mobileMu.Unlock()
}

// AmethystCall вызывает метод ядра. Возвращает JSON {"ok":bool,"result":"<json>","error":"..."}.
// Строку-результат Swift обязан освободить через AmethystFree.
//
//export AmethystCall
func AmethystCall(cMethod, cArgs *C.char) *C.char {
	method := C.GoString(cMethod)
	args := C.GoString(cArgs)

	var resp struct {
		OK     bool   `json:"ok"`
		Result string `json:"result"`
		Error  string `json:"error"`
	}
	mobileMu.Lock()
	app := mobileApp
	mobileMu.Unlock()
	if app == nil {
		resp.Error = "ядро не запущено"
	} else if out, err := dispatch(app, method, args); err != nil {
		resp.Error = err.Error()
	} else {
		resp.OK = true
		resp.Result = out
	}
	b, _ := json.Marshal(resp)
	return C.CString(string(b))
}

//export AmethystFree
func AmethystFree(p *C.char) { C.free(unsafe.Pointer(p)) }

// main нужен, чтобы пакет был main (c-archive). При линковке как архив не вызывается.
func main() {}
