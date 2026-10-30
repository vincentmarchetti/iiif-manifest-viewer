//const fs = require('fs');
import * as fs from 'fs';
import { TextEncoder, TextDecoder } from 'util';


function tsfile( inText ){
    const encoded = Buffer.from(inText,"utf8").toString("base64");
    return `
function b64_to_string( b64str ){
    const bytes = Uint8Array.fromBase64( b64str );
    return new TextDecoder("utf-8").decode(bytes);
}

const x3d_init_b64 = "${encoded}";

export const x3d_init = b64_to_string(x3d_init_b64);
`;
}
//const [inputPath, outputPath = 'output.json'] = process.argv.slice(2);

const inputPath="./x3d_init.xml";
const outputPath="./src/x3d_init.ts";

if (!inputPath) {
  console.error('Usage: node text-to-json.js <input.txt> [output.json]');
  process.exit(1);
}

try {
  const text = fs.readFileSync(inputPath, 'utf8');  
  fs.writeFileSync(outputPath, tsfile(text));
} catch (err) {
  console.error(`Error: ${err.message}`);
  process.exit(1);
}