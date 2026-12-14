package main

import (
	"encoding/json"
	"fmt"
	"reflect"
)

// Мост фронтенд ↔ ядро для мобильной сборки. Фронтенд шлёт имя метода и JSON-массив
// аргументов, dispatch находит метод по имени (рефлексия), раскладывает аргументы
// и возвращает результат как JSON. Так не нужно руками перечислять все ~60 методов,
// и на десктопе, и на мобильном зовётся один и тот же код App.
//
// Соглашение по результатам: метод возвращает (T), (T, error), (error) или ничего.
// Ненулевая error превращается в ошибку моста, значение T сериализуется в JSON.

var errorType = reflect.TypeOf((*error)(nil)).Elem()

func dispatch(recv any, method, argsJSON string) (string, error) {
	m := reflect.ValueOf(recv).MethodByName(method)
	if !m.IsValid() {
		return "", fmt.Errorf("неизвестный метод: %s", method)
	}
	mt := m.Type()

	var raw []json.RawMessage
	if s := trimSpace(argsJSON); s != "" && s != "null" {
		if err := json.Unmarshal([]byte(argsJSON), &raw); err != nil {
			return "", fmt.Errorf("аргументы %s: %w", method, err)
		}
	}
	if len(raw) != mt.NumIn() {
		return "", fmt.Errorf("%s: нужно %d аргументов, пришло %d", method, mt.NumIn(), len(raw))
	}

	in := make([]reflect.Value, mt.NumIn())
	for i := 0; i < mt.NumIn(); i++ {
		pv := reflect.New(mt.In(i))
		if err := json.Unmarshal(raw[i], pv.Interface()); err != nil {
			return "", fmt.Errorf("%s аргумент %d: %w", method, i+1, err)
		}
		in[i] = pv.Elem()
	}

	var result any
	var callErr error
	for _, o := range m.Call(in) {
		if o.Type() == errorType {
			if !o.IsNil() {
				callErr = o.Interface().(error)
			}
			continue
		}
		result = o.Interface()
	}
	if callErr != nil {
		return "", callErr
	}
	if result == nil {
		return "null", nil
	}
	b, err := json.Marshal(result)
	if err != nil {
		return "", err
	}
	return string(b), nil
}

func trimSpace(s string) string {
	for len(s) > 0 && (s[0] == ' ' || s[0] == '\t' || s[0] == '\n' || s[0] == '\r') {
		s = s[1:]
	}
	for len(s) > 0 {
		c := s[len(s)-1]
		if c != ' ' && c != '\t' && c != '\n' && c != '\r' {
			break
		}
		s = s[:len(s)-1]
	}
	return s
}
