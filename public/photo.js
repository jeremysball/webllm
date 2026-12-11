const form = document.querySelector('#photo-form');
const fileInput = document.querySelector('#photo-file');
const backend = document.querySelector('#photo-backend');
const status = document.querySelector('#photo-status');
const previews = document.querySelector('#photo-previews');
const original = document.querySelector('#photo-original');
const rendered = document.querySelector('#photo-edges');
const button = form.querySelector('button');
const kernel = new Float32Array([0, -1, 0, -1, 4, -1, 0, -1, 0]);

async function detectOnWebNN(pixels, width, height) {
  if (!navigator.ml || typeof MLGraphBuilder === 'undefined') {
    throw new Error('WebNN is unavailable. Select JavaScript (CPU) to run the photo test.');
  }

  const context = await navigator.ml.createContext({ deviceType: 'npu' });
  try {
    const descriptor = { dataType: 'float32', shape: [1, 1, height, width] };
    const builder = new MLGraphBuilder(context);
    const input = builder.input('photo', descriptor);
    const filter = builder.constant({ dataType: 'float32', shape: [1, 1, 3, 3] }, kernel);
    const convolution = builder.conv2d(input, filter, { padding: [1, 1, 1, 1] });
    const graph = await builder.build({ edges: convolution });
    const source = await context.createTensor({ ...descriptor, writable: true });
    const target = await context.createTensor({ ...descriptor, readable: true });
    context.writeTensor(source, pixels);
    context.dispatch(graph, { photo: source }, { edges: target });
    const edges = new Float32Array(await context.readTensor(target));
    const devices = Array.from(graph.devices ?? []);
    return { edges, device: devices.length ? devices.join(', ') : 'NPU requested, device unreported' };
  } finally {
    context.destroy?.();
  }
}

function detectOnCPU(pixels, width, height) {
  const edges = new Float32Array(pixels.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      edges[i] = 4 * pixels[i]
        - (x > 0 ? pixels[i - 1] : 0)
        - (x + 1 < width ? pixels[i + 1] : 0)
        - (y > 0 ? pixels[i - width] : 0)
        - (y + 1 < height ? pixels[i + width] : 0);
    }
  }
  return { edges, device: 'JavaScript CPU' };
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const file = fileInput.files[0];
  if (!file) return;
  const useWebNN = backend.value === 'npu';
  button.disabled = true;
  status.textContent = 'Reading photo…';
  previews.hidden = true;

  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 768 / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    original.width = rendered.width = width;
    original.height = rendered.height = height;
    const source = original.getContext('2d');
    try {
      source.drawImage(bitmap, 0, 0, width, height);
    } finally {
      bitmap.close();
    }

    const rgba = source.getImageData(0, 0, width, height).data;
    const pixels = new Float32Array(width * height);
    for (let i = 0; i < pixels.length; i++) {
      pixels[i] = (0.2126 * rgba[4 * i] + 0.7152 * rgba[4 * i + 1] + 0.0722 * rgba[4 * i + 2]) / 255;
    }

    status.textContent = 'Detecting edges…';
    const { edges, device } = useWebNN
      ? await detectOnWebNN(pixels, width, height)
      : detectOnCPU(pixels, width, height);
    const target = rendered.getContext('2d');
    const image = target.createImageData(width, height);
    for (let i = 0; i < edges.length; i++) {
      const shade = Math.abs(edges[i]) * 510;
      image.data[4 * i] = image.data[4 * i + 1] = image.data[4 * i + 2] = shade;
      image.data[4 * i + 3] = 255;
    }
    target.putImageData(image, 0, 0);
    previews.hidden = false;
    status.textContent = width + ' × ' + height + ' pixels · ' + device;
  } catch (error) {
    status.textContent = error.message || String(error);
  } finally {
    button.disabled = false;
  }
});
