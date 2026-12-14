package main

// fileFilter — фильтр для диалогов выбора файла (имя и маска), общий тип,
// чтобы ядро не зависело от Wails. Десктоп переводит его в runtime.FileFilter,
// на мобильном диалогов нет.
type fileFilter struct {
	name    string
	pattern string
}

// ImportResult — итог импорта хостов (Termora/MobaXterm). Тип общий, чтобы
// мобильные заглушки импорта могли на него ссылаться.
type ImportResult struct {
	Found    int      `json:"found"`
	Added    int      `json:"added"`
	Skipped  int      `json:"skipped"`
	Warnings []string `json:"warnings"`
}
