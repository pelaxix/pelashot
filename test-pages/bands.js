// Fills #bands with 200px colour bands. The colour encodes the band number, so a test can tell
// from any pixel exactly which part of the page it came from.
window.bandColor = (i) => `rgb(${(i * 37) % 256}, ${(i * 91) % 256}, ${(i * 53 + 80) % 256})`;
window.addBands = (host, from, count, width) => {
  for (let i = from; i < from + count; i++) {
    const d = document.createElement('div');
    d.className = 'band';
    d.style.cssText = `height:200px;background:${window.bandColor(i)};${width ? `width:${width}px;` : ''}color:#fff;font:bold 40px sans-serif;box-sizing:border-box;padding:20px 0 0 500px`;
    d.textContent = `Band ${i}`;
    host.appendChild(d);
  }
};
