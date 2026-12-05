import sys, qrcode
from qrcode.image.svg import SvgPathImage
url = sys.argv[1]
qr = qrcode.QRCode(error_correction=qrcode.constants.ERROR_CORRECT_M, border=0, box_size=10)
qr.add_data(url); qr.make(fit=True)
n = qr.modules_count
d = []
for y,row in enumerate(qr.modules):
    for x,v in enumerate(row):
        if v: d.append(f"M{x} {y}h1v1h-1z")
open(sys.argv[2],"w").write(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {n} {n}" shape-rendering="crispEdges"><path fill="#1E120A" d="{"".join(d)}"/></svg>')
print("modules", n)
