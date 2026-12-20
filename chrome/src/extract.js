importScripts("wasm_exec.js");
onmessage = async ({ data }) => {
  self.pageURL = data;
  const go = new Go();
  try {
    const { instance } = await WebAssembly.instantiateStreaming(
      fetch("lux.wasm"),
      go.importObject,
    );
    await go.run(instance);
  } finally {
    postMessage("[]");
  }
};
