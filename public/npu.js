const check = document.querySelector('#check-npu');
  const result = document.querySelector('#webnn-status');

  check.addEventListener('click', async () => {
    if (!navigator.ml || typeof MLGraphBuilder === 'undefined') {
      result.textContent = 'WebNN is unavailable in this browser. Check the WebNN setting in Chrome or Edge.';
      return;
    }

    check.disabled = true;
    result.textContent = 'Requesting a WebNN NPU context…';
    let context;
    let step = 'Context creation';
    try {
      context = await navigator.ml.createContext({ deviceType: 'npu' });
      step = 'Graph compilation';
      const builder = new MLGraphBuilder(context);
      const descriptor = { dataType: 'float32', shape: [2, 2] };
      const input = builder.input('input', descriptor);
      const weights = builder.constant(descriptor, new Float32Array([1, 2, 3, 4]));
      const graph = await builder.build({ output: builder.matmul(input, weights) });

      step = 'Graph execution';
      const inputTensor = await context.createTensor({ ...descriptor, writable: true });
      const outputTensor = await context.createTensor({ ...descriptor, readable: true });
      context.writeTensor(inputTensor, new Float32Array([1, 0, 0, 1]));
      context.dispatch(graph, { input: inputTensor }, { output: outputTensor });
      const values = new Float32Array(await context.readTensor(outputTensor));
      if (values.length !== 4 || values.some((value, index) => value !== index + 1)) {
        throw new Error('Unexpected matrix multiplication result.');
      }

      const devices = Array.from(graph.devices ?? []);
      result.textContent = devices.length
        ? 'WebNN graph passed. Browser-reported devices: ' + devices.join(', ') + '.'
        : 'WebNN graph passed with an NPU request. This browser did not report the execution device.';
    } catch (error) {
      result.textContent = step + ' failed: ' + (error.message || String(error));
    } finally {
      check.disabled = false;
      context?.destroy?.();
    }
  });
