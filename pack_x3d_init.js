//const fs = require('fs');
/*
Developer note 20261203
This 'packing' script is required because we want to have XML text, namely
the contents of the file x3d_init.xml; available as a Javascript variable
for passing to X_ITE to initialize a scene from XML encoded text.

However, just simply embedding XML text in a .js file would require
a lot of Javascript literal text escaping; or as here, just encoding the
whole this as b64 text, composed entirely of safe characters.

It is possible in future to look for some bundler package that could do
this entirely within a build script.

*/
import * as fs from 'fs';
import { TextEncoder, TextDecoder } from 'util';

const inputPath="./x3d_init.xml";
const outputPath="./src/x3d_init.ts";

function tsfile( inText ){
    const encoded = Buffer.from(inText,"utf8").toString("base64");
    return `
// file generated ${new Date().toISOString()}
// by script pack_x3d_init.js from input ${inputPath}

function b64_to_string( b64str ){
    const bytes = Uint8Array.fromBase64( b64str );
    return new TextDecoder("utf-8").decode(bytes);
}

const x3d_init_b64 = "${encoded}";

export const x3d_init = b64_to_string(x3d_init_b64);
`;
}


if (!inputPath) {
  console.error('Usage: node text-to-json.js <input.txt> [output.json]');
  process.exit(1);
}

try {
  const text = fs.readFileSync(inputPath, 'utf8');  
  fs.writeFileSync(outputPath, tsfile(text));
  console.info(`packed ${inputPath} ==> ${outputPath}`);
} catch (err) {
  console.error(`Error: ${err.message}`);
  process.exit(1);
}