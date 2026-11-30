export function samplePdf() {
  const stream = (text) => '<< /Length ' + text.length + ' >>\nstream\n' + text + '\nendstream'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 500 330] /Contents 5 0 R >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 500 330] /Contents 6 0 R /Rotate 90 >>',
    stream('1 w 35 35 430 260 re S 160 85 180 140 re S 35 165 m 465 165 l S'),
    stream('2 w 50 50 400 230 re S 230 80 120 175 re S 250 50 m 250 280 l S'),
  ]
  let result = '%PDF-1.4\n'
  const offsets = ['0000000000 65535 f \n']
  objects.forEach((object, index) => {
    offsets.push(String(result.length).padStart(10, '0') + ' 00000 n \n')
    result += (index + 1) + ' 0 obj\n' + object + '\nendobj\n'
  })
  const offset = result.length
  return Buffer.from(result + 'xref\n0 ' + offsets.length + '\n' + offsets.join('') + 'trailer\n<< /Size ' + offsets.length + ' /Root 1 0 R >>\nstartxref\n' + offset + '\n%%EOF\n')
}
