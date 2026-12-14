package main

import "context"

// emit отправляет событие во фронтенд. Реализация подставляется под платформу:
// на десктопе — через Wails (events_desktop.go), на мобильном — через нативный
// мост (events_mobile.go). Так один и тот же код ядра работает и там, и там.
var emitFunc = func(ctx context.Context, event string, data ...any) {}

func emit(ctx context.Context, event string, data ...any) { emitFunc(ctx, event, data...) }
