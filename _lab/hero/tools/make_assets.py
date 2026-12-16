# Builds plates, masks and the placeholder professor. PIL only (no numpy on this machine).
#   python tools/make_assets.py [debug_dir]
import sys, os
from PIL import Image, ImageDraw, ImageFilter, ImageChops
Image.MAX_IMAGE_PIXELS = None
HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, '..', 'src', 'monet_footbridge_ng.jpg')
OUT = os.path.join(HERE, '..')
DBG = sys.argv[1] if len(sys.argv) > 1 else None

full = Image.open(SRC).convert('RGB')
FW, FH = full.size  # 6000 x 5821

# crops (in full-res px)
Y0 = 1050
CROP_WIDE = (0, Y0, FW, Y0 + round(FW * 9 / 16))
PW = round(FH * 9 / 16)
CROP_PHONE = ((FW - PW) // 2, 0, (FW - PW) // 2 + PW, FH)

def save_plate(box, size, name, q=82):
    im = full.crop(box).resize(size, Image.LANCZOS)
    p = os.path.join(OUT, name)
    im.save(p, 'WEBP', quality=q, method=6)
    print(name, os.path.getsize(p) // 1024, 'KB')

save_plate(CROP_WIDE, (2400, 1350), 'plate_16x9_2400.webp', 38)
save_plate(CROP_WIDE, (1200, 675), 'plate_16x9_1200.webp', 60)
save_plate(CROP_PHONE, (720, 1280), 'plate_9x16.webp', 55)

# ---------- master masks at 1400 x 1358 (painting coordinates seen in preview.jpg) ----------
MW, MH = 1400, 1358
mst = full.resize((MW, MH), Image.LANCZOS)
r, g, b = mst.split()

def poly(pts, blur=0, fill=255):
    im = Image.new('L', (MW, MH), 0)
    ImageDraw.Draw(im).polygon(pts, fill=fill)
    return im.filter(ImageFilter.GaussianBlur(blur)) if blur else im

def curve(top, bottom, pad_up, pad_dn):
    return [(x, y - pad_up) for x, y in top] + [(x, y + pad_dn) for x, y in reversed(bottom)]

# bridge: arch from left edge to right edge; rails on top, deck underneath
rail_top = [(0, 385), (120, 350), (260, 325), (420, 308), (600, 298), (770, 296), (950, 305), (1130, 325), (1270, 355), (1400, 400)]
deck_bot = [(0, 640), (60, 650), (200, 615), (400, 570), (600, 548), (800, 540), (1000, 552), (1200, 590), (1320, 625), (1400, 670)]
bridge_poly = poly(curve(rail_top, deck_bot, 14, 12), 4)
# inside the polygon, favour the blue-grey painted wood; keep the dark gaps partly stable too
blueness = ImageChops.subtract(b, g).point(lambda v: min(255, v * 9))
lightness = ImageChops.lighter(r, ImageChops.lighter(g, b)).point(lambda v: 255 if v > 150 else 0)
rails = ImageChops.lighter(blueness, ImageChops.multiply(lightness, Image.new('L', (MW, MH), 160)))
rails = rails.filter(ImageFilter.MaxFilter(5)).filter(ImageFilter.GaussianBlur(3))
B = ImageChops.multiply(bridge_poly, ImageChops.lighter(rails, Image.new('L', (MW, MH), 120)))

# pond water (everything that reads as water surface, excluding side reeds and the grass under the bridge)
pond = poly([(185, 700), (330, 672), (560, 655), (800, 668), (1020, 690), (1180, 740), (1235, 830), (1260, 1000),
             (1290, 1358), (0, 1358), (0, 1010), (90, 940), (150, 860), (175, 780)], 14)
# lily flowers / pads: pink and bright blobs inside the pond stay still
pink = ImageChops.subtract(r, g).point(lambda v: min(255, max(0, v - 6) * 14))
bright = ImageChops.subtract(r, b).point(lambda v: min(255, max(0, v - 10) * 4))  # yellow-ish pads
flowers = ImageChops.lighter(pink, bright).filter(ImageFilter.MaxFilter(3)).filter(ImageFilter.GaussianBlur(1.5))
flowers = ImageChops.multiply(flowers, pond)
B = ImageChops.lighter(B, flowers.point(lambda v: min(255, int(v * 1.0))))
B = B.filter(ImageFilter.GaussianBlur(1.2))

inv_b = B.point(lambda v: 255 - v)
R = ImageChops.multiply(pond, inv_b)
# foliage: everything that is not water and not bridge; trimmed slightly at the very bottom signature band
sig = poly([(900, 1300), (1400, 1300), (1400, 1358), (900, 1358)], 10).point(lambda v: v)
G = ImageChops.multiply(pond.point(lambda v: 255 - v), inv_b)
G = ImageChops.subtract(G, sig)
# willow bias: left-top hanging willows and top canopy keep full strength; the dark trunk gap is calm-ish
calm = poly([(560, 80), (700, 60), (760, 330), (640, 330)], 40).point(lambda v: v // 3)
G = ImageChops.subtract(G, calm)

# depth: 0 far (canopy) .. 1 near (pond foreground / reeds)
depth = Image.new('L', (MW, MH))
dp = depth.load()
for y in range(MH):
    t = y / (MH - 1)
    v = 0.12 + 0.30 * min(1, t / 0.45) if t < 0.5 else 0.42 + 0.58 * ((t - 0.5) / 0.5)
    for x in range(MW):
        dp[x, y] = int(v * 255)
reeds = ImageChops.lighter(poly([(0, 560), (190, 640), (170, 1000), (0, 1100)], 40), poly([(1200, 640), (1400, 600), (1400, 1358), (1260, 1358)], 40))
depth = ImageChops.lighter(depth, reeds.point(lambda v: int(v * 0.9)))
bridge_flat = ImageChops.multiply(bridge_poly, Image.new('L', (MW, MH), 120))
depth = ImageChops.lighter(depth, bridge_flat)  # the bridge sits mid-depth
depth = depth.filter(ImageFilter.GaussianBlur(10))

master = Image.merge('RGBA', (R, G, B, depth))
if DBG:
    os.makedirs(DBG, exist_ok=True)
    Image.merge('RGB', (R, G, B)).resize((700, 679)).save(os.path.join(DBG, 'mask_master_rgb.png'))
    depth.resize((350, 340)).save(os.path.join(DBG, 'depth_master.png'))
    # overlay check
    ov = mst.convert('RGBA').resize((700, 679))
    tint = Image.merge('RGB', (R, G, B)).resize((700, 679))
    Image.blend(ov.convert('RGB'), tint, 0.5).save(os.path.join(DBG, 'mask_overlay.png'))

def save_mask(box, size, name):
    sx = MW / FW
    sy = MH / FH
    mb = (box[0] * sx, box[1] * sy, box[2] * sx, box[3] * sy)
    im = master.resize((size[0] * 2, size[1] * 2), Image.BILINEAR, box=mb).resize(size, Image.LANCZOS)
    p = os.path.join(OUT, name)
    im.save(p, 'WEBP', quality=92, alpha_quality=95, exact=True, method=6)
    print(name, os.path.getsize(p) // 1024, 'KB')
    if DBG:
        im.convert('RGB').save(os.path.join(DBG, name + '.rgb.png'))
        im.split()[3].save(os.path.join(DBG, name + '.depth.png'))

save_mask(CROP_WIDE, (800, 450), 'mask_16x9.webp')
save_mask(CROP_PHONE, (360, 640), 'mask_9x16.webp')

# ---------- placeholder professor (clearly temporary flat clip-art) ----------
S = 2
W, H = 600 * S, 1400 * S
asim = Image.new('RGBA', (W, H), (0, 0, 0, 0))
d = ImageDraw.Draw(asim)
def P(pts): return [(x * S, y * S) for x, y in pts]
def E(cx, cy, rx, ry): return [(cx - rx) * S, (cy - ry) * S, (cx + rx) * S, (cy + ry) * S]
NAVY = (44, 42, 110, 255); NAVY_D = (30, 29, 80, 255); SKIRT = (36, 40, 74, 255)
BLUE = (42, 128, 214, 255); BLUE_D = (28, 96, 176, 255); SKIN = (201, 140, 98, 255); WHITE = (244, 244, 240, 255)
# legs + shoes
d.polygon(P([(215, 800), (385, 800), (400, 1330), (305, 1330), (300, 900), (295, 1330), (200, 1330)]), fill=SKIRT)
d.polygon(P([(195, 1325), (305, 1325), (310, 1370), (170, 1372)]), fill=(24, 24, 30, 255))
d.polygon(P([(295, 1325), (405, 1325), (430, 1372), (290, 1370)]), fill=(24, 24, 30, 255))
# long skirt body
d.polygon(P([(190, 760), (410, 760), (440, 1330), (160, 1330)]), fill=SKIRT)
# torso / cardigan with white top
d.polygon(P([(180, 330), (420, 330), (455, 520), (470, 800), (130, 800), (145, 520)]), fill=NAVY)
d.polygon(P([(255, 340), (345, 340), (340, 780), (260, 780)]), fill=WHITE)
d.polygon(P([(255, 340), (262, 780), (232, 780), (236, 360)]), fill=NAVY_D)
# arms
d.polygon(P([(140, 360), (185, 350), (190, 640), (205, 830), (160, 840), (125, 640)]), fill=NAVY)
d.polygon(P([(460, 360), (415, 350), (410, 640), (395, 830), (440, 840), (475, 640)]), fill=NAVY)
d.ellipse(E(182, 850, 24, 28), fill=SKIN); d.ellipse(E(418, 850, 24, 28), fill=SKIN)
# hijab drape (free fabric over the chest) + head wrap
hij_drape = [(190, 260), (410, 260), (452, 360), (478, 520), (462, 640), (400, 700), (300, 660), (205, 702), (140, 640), (122, 520), (150, 360)]
d.polygon(P(hij_drape), fill=BLUE)
d.ellipse(E(300, 175, 112, 135), fill=BLUE)
# lattice pattern clipped to the hijab
pat = Image.new('L', (W, H), 0)
pd = ImageDraw.Draw(pat)
for gy in range(40, 720, 38):
    for gx in range(100, 520, 38):
        off = 19 if (gy // 38) % 2 else 0
        pd.rounded_rectangle([(gx + off) * S, gy * S, (gx + off + 20) * S, (gy + 20) * S], radius=6 * S, fill=255)
hij_mask = Image.new('L', (W, H), 0)
hd = ImageDraw.Draw(hij_mask)
hd.polygon(P(hij_drape), fill=255); hd.ellipse(E(300, 175, 112, 135), fill=255)
asim.paste(Image.new('RGBA', (W, H), WHITE), (0, 0), ImageChops.multiply(pat, hij_mask))
d = ImageDraw.Draw(asim)
d.line(P([(190, 262), (122, 520), (140, 640)]), fill=BLUE_D, width=6 * S)
d.line(P([(410, 262), (478, 520), (462, 640)]), fill=BLUE_D, width=6 * S)
# face
d.ellipse(E(300, 190, 58, 72), fill=SKIN)
d.ellipse(E(280, 182, 5, 6), fill=(40, 28, 24, 255)); d.ellipse(E(320, 182, 5, 6), fill=(40, 28, 24, 255))
d.arc([x * S for x in (280, 205, 320, 232)], 20, 160, fill=(150, 70, 60, 255), width=4 * S)
d.polygon(P([(252, 140), (348, 140), (330, 120), (270, 120)]), fill=BLUE)  # hijab brow edge
asim = asim.resize((600, 1400), Image.LANCZOS)
asim.save(os.path.join(OUT, 'asim_placeholder.png'), optimize=True)
print('asim_placeholder.png', os.path.getsize(os.path.join(OUT, 'asim_placeholder.png')) // 1024, 'KB')

# hijab mask: white where fabric may move, stronger toward free edges (bottom + outer sides)
hm = Image.new('L', (600, 1400), 0)
hp = hm.load()
hs = hij_mask.resize((600, 1400), Image.LANCZOS)
hsp = hs.load()
for y in range(150, 720):
    ty = (y - 150) / 550.0
    for x in range(100, 520):
        a = hsp[x, y]
        if not a: continue
        side = min(1.0, abs(x - 300) / 170.0)
        v = (0.10 + 0.9 * ty * ty) * (0.55 + 0.45 * side)
        hp[x, y] = int(a * min(1.0, v))
face_cut = Image.new('L', (600, 1400), 255)
ImageDraw.Draw(face_cut).ellipse([242, 118, 358, 262], fill=0)
hm = ImageChops.multiply(hm, face_cut).filter(ImageFilter.GaussianBlur(6))
hm.save(os.path.join(OUT, 'asim_placeholder_hijab_mask.png'), optimize=True)
if DBG:
    bg = Image.new('RGBA', (600, 1400), (120, 150, 110, 255)); bg.alpha_composite(asim)
    bg.convert('RGB').save(os.path.join(DBG, 'asim_check.png')); hm.save(os.path.join(DBG, 'hijab_check.png'))
