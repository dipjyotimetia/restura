function StringDecoder(encoding) {
  this.encoding = (encoding || 'utf-8').toLowerCase();
}
StringDecoder.prototype.write = function (buf) {
  return globalThis.Buffer.from(buf || []).toString(this.encoding);
};
StringDecoder.prototype.end = function () {
  return '';
};
module.exports = { StringDecoder: StringDecoder };
