# Builds gl/ct.atm.json (ATMs and petrol stations that have an ATM) from the BBBike Cape Town extract.
# Run: pip install osmium; curl -O https://download.bbbike.org/osm/bbbike/CapeTown/CapeTown.osm.pbf; python3 tools/mka.py CapeTown.osm.pbf gl/ct.atm.json
# A petrol station counts when it has atm=yes or an amenity=atm lies within 60 m (V2 / Organic Maps shows those as "Petrol Station - ATM").
import sys, json, math, osmium
src, out = sys.argv[1], sys.argv[2]
class H(osmium.SimpleHandler):
    def __init__(s): super().__init__(); s.atm = []; s.fuel = []
    def _add(s, lat, lon, tags):
        a = tags.get('amenity')
        if a == 'atm': s.atm.append((lat, lon, tags.get('operator') or tags.get('brand') or tags.get('name') or tags.get('network') or ''))
        if a == 'fuel': s.fuel.append((lat, lon, tags.get('name') or tags.get('brand') or tags.get('operator') or '', tags.get('atm') == 'yes'))
    def node(s, n):
        if n.tags and n.location.valid(): s._add(n.location.lat, n.location.lon, n.tags)
    def area(s, a):
        if a.tags.get('amenity') in ('atm', 'fuel'):
            try:
                pts = [(x.lat, x.lon) for x in next(iter(a.outer_rings()))]
                s._add(sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts), a.tags)
            except Exception: pass
h = H(); h.apply_file(src, locations=True)
def dist(a, b, c, e): return math.hypot((a - c) * 111000, (b - e) * 111000 * math.cos(math.radians(a)))
rows, used = [], set()
for la, lo, nm, yes in h.fuel:
    near = [i for i, x in enumerate(h.atm) if dist(la, lo, x[0], x[1]) < 60]
    if yes or near:
        used.update(near); rows.append([(nm or 'Petrol station').replace(',', ' /'), round(la, 5), round(lo, 5), 'f'])
for i, x in enumerate(h.atm):
    if i not in used: rows.append([(x[2] or 'ATM').replace(',', ' /'), round(x[0], 5), round(x[1], 5), 'a'])
json.dump({'src': 'BBBike Cape Town extract', 'rows': rows}, open(out, 'w'), separators=(',', ':'), ensure_ascii=False)
print(len(rows), 'rows')
