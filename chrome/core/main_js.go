package main

import (
	"encoding/json"
	"github.com/iawia002/lux/extractors"
	"github.com/iawia002/lux/request"
	"syscall/js"
)

func main() {
	request.SetOptions(request.Options{RetryTimes: 1, Silent: true})
	url := js.Global().Get("pageURL").String()
	items, err := extractors.Extract(url, extractors.Options{})
	if err != nil {
		js.Global().Call("postMessage", "[]")
		return
	}
	data, err := json.Marshal(items)
	if err != nil {
		panic(err)
	}
	js.Global().Call("postMessage", string(data))
}
