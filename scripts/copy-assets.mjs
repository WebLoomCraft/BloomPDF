// Copies fonts, decoders and OCR data out of node_modules into public/vendor,
// so the app never loads anything from another site. Rerun after upgrading pdfjs-dist or tesseract.js.
import fs from 'node:fs';
const nm = 'node_modules';
const out = 'public/vendor';
fs.rmSync(out, { recursive: true, force: true });
const copy = (from, to, filter) => fs.cpSync(`${nm}/${from}`, `${out}/${to}`, { recursive: true, filter });
copy('pdfjs-dist/cmaps', 'pdfjs/cmaps');
copy('pdfjs-dist/standard_fonts', 'pdfjs/standard_fonts');
copy('pdfjs-dist/iccs', 'pdfjs/iccs');
copy('pdfjs-dist/wasm', 'pdfjs/wasm');
copy('tesseract.js/dist/worker.min.js', 'ocr/worker.min.js');
copy('tesseract.js-core/tesseract-core-simd-lstm.wasm.js', 'ocr/tesseract-core-simd-lstm.wasm.js');
copy('tesseract.js-core/LICENSE', 'ocr/LICENSE');
copy('@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz', 'ocr/eng.traineddata.gz');
