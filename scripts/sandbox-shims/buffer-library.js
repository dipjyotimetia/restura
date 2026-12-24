// The `buffer` library of the sandbox: the npm package, plus the `base64url`
// encoding that it lacks and that scripts use to read JWTs. The path is spelled
// out because the bundler aliases plain `buffer` to ./buffer.js.
const library = require('../../node_modules/buffer/index.js');
const { Buffer } = library;

const isBase64Url = (encoding) => String(encoding).toLowerCase() === 'base64url';
const { from, isEncoding, byteLength } = Buffer;
const { toString } = Buffer.prototype;

// The package's base64 decoder already accepts the URL-safe alphabet.
Buffer.from = (value, encoding, length) =>
  from(value, isBase64Url(encoding) ? 'base64' : encoding, length);
Buffer.byteLength = (value, encoding) =>
  byteLength(value, isBase64Url(encoding) ? 'base64' : encoding);
Buffer.isEncoding = (encoding) => isBase64Url(encoding) || isEncoding(encoding);
Buffer.prototype.toString = function (encoding, start, end) {
  if (!isBase64Url(encoding)) return toString.apply(this, arguments);
  return toString
    .call(this, 'base64', start, end)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
};

module.exports = library;
