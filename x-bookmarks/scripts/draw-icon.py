# Generates public/img/logo-{16,32,48,128}.png (no dependencies):
#   python3 scripts/draw-icon.py public/img
import struct, zlib, sys, math
out = sys.argv[1]

def lerp(a, b, t): return tuple(a[i] + (b[i]-a[i])*t for i in range(3))
C1, C2 = (16, 185, 129), (15, 118, 110)   # emerald -> teal
MARK = (15, 118, 110)

def in_rrect(x, y, inset=0.03, r=0.22):
    lo, hi = inset, 1 - inset
    if not (lo <= x <= hi and lo <= y <= hi): return False
    cx = min(max(x, lo + r), hi - r); cy = min(max(y, lo + r), hi - r)
    return (x-cx)**2 + (y-cy)**2 <= r*r

RIB = [(0.29, 0.17), (0.71, 0.17), (0.71, 0.85), (0.50, 0.68), (0.29, 0.85)]
def in_poly(x, y, poly=RIB):
    inside = False
    for i in range(len(poly)):
        (x1, y1), (x2, y2) = poly[i], poly[(i+1) % len(poly)]
        if (y1 > y) != (y2 > y) and x < (x2-x1)*(y-y1)/(y2-y1) + x1:
            inside = not inside
    return inside

def seg_d(px, py, a, b):
    (ax, ay), (bx, by) = a, b
    dx, dy = bx-ax, by-ay
    t = max(0, min(1, ((px-ax)*dx + (py-ay)*dy) / (dx*dx+dy*dy)))
    return math.hypot(px-(ax+t*dx), py-(ay+t*dy))

X1 = ((0.40, 0.31), (0.60, 0.53)); X2 = ((0.60, 0.31), (0.40, 0.53))
def in_x(x, y, w):
    return seg_d(x, y, *X1) <= w or seg_d(x, y, *X2) <= w

def render(size, ss=6, with_x=True):
    w = 0.045 if size >= 48 else 0.06
    rows = []
    for py in range(size):
        row = bytearray([0])
        for px in range(size):
            acc = [0.0, 0.0, 0.0, 0.0]
            for sy in range(ss):
                for sx in range(ss):
                    x = (px + (sx+0.5)/ss) / size; y = (py + (sy+0.5)/ss) / size
                    if not in_rrect(x, y): continue
                    if in_poly(x, y):
                        col = MARK if (with_x and in_x(x, y, w)) else (255, 255, 255)
                    else:
                        col = lerp(C1, C2, (x + y) / 2)
                    acc[0] += col[0]; acc[1] += col[1]; acc[2] += col[2]; acc[3] += 1
            n = ss*ss
            if acc[3]:
                row += bytes([round(acc[0]/acc[3]), round(acc[1]/acc[3]), round(acc[2]/acc[3]), round(255*acc[3]/n)])
            else:
                row += bytes(4)
        rows.append(bytes(row))
    raw = b''.join(rows)
    def chunk(t, d): return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t+d) & 0xffffffff)
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 6, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b'')

for s in (16, 32, 48, 128):
    open(f'{out}/logo-{s}.png', 'wb').write(render(s, with_x=s >= 32))
