// Pack a directory into app.asar with the unpack patterns Mailspring expects.
// Usage: node pack-asar.js <srcDir> <outDir>   (writes outDir/app.asar + outDir/app.asar.unpacked)

const path = require('path');
const fs = require('fs');
const asar = require('@electron/asar');

const [, , srcDir, outDir] = process.argv;
if (!srcDir || !outDir) {
  console.error('Usage: node pack-asar.js <srcDir> <outDir>');
  process.exit(1);
}
fs.mkdirSync(outDir, { recursive: true });

asar.createPackageWithOptions(
  srcDir,
  path.join(outDir, 'app.asar'),
  {
    unpack: '{mailsync,**/*.node,**/all_licenses.html,**/emoji.json,**/FileSaver.js}',
    unpackDir: '{src/quickpreview,static/extensions}',
  }
).then(() => console.log('Packed OK')).catch(e => { console.error(e); process.exit(1); });
