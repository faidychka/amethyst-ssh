//go:build !mobile

package main

// Импорт из Termora и MobaXterm — работа с локальными файлами Windows, только
// на десктопе. На мобильном эти методы заглушены (platform_mobile.go).

func (a *App) TermoraPath() string { return defaultTermoraDB() }

func (a *App) ImportTermora(path string) (ImportResult, error) {
	hosts, res, err := importTermora(path)
	if err != nil {
		return res, err
	}
	n, err := a.store.Add(hosts)
	res.Added = n
	res.Skipped += len(hosts) - n
	return res, err
}

// MobaPaths: найденные файлы MobaXterm.ini (первый подставляется в поле).
func (a *App) MobaPaths() []string { return mobaPaths() }

func (a *App) PickImportFile() (string, error) {
	return pickFile(a.ctx, "Сессии MobaXterm", []fileFilter{{"MobaXterm (*.ini; *.mxtsessions)", "*.ini;*.mxtsessions"}})
}

// ImportMoba переносит SSH-сессии и папки из MobaXterm.
func (a *App) ImportMoba(path string) (ImportResult, error) {
	hosts, res, err := importMoba(path)
	if err != nil {
		return res, err
	}
	n, err := a.store.Add(hosts)
	res.Added = n
	res.Skipped += len(hosts) - n
	return res, err
}
