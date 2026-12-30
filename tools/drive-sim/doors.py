"""python3 doors.py <ota folder> [case ...]: a place with more than one entrance: the quickest one is used, any of them is arrived, and how one is added. v128"""
import sys; sys.path[:0]=[__import__('os').path.dirname(__import__('os').path.abspath(__file__))]
from cases import *
from urllib.parse import unquote
xy=lambda la,lo:((lo-LON)*KX,(la-LAT)*KY)
A=(1000,0); B=(1035,-90)      # A on the main street, B round the corner (turn at x=1100), about 97 m apart
def near(p,q,m=20): return math.dist(p,q)<m
class D(Sim):
    slow=(); fail=(); held=()
    def serve(s,r):
        u=r.request.url
        if 'calculateRoute' in u and '/calculateRoute/' in u:
            pts=[xy(*map(float,x.split(','))) for x in unquote(u).split('/calculateRoute/')[1].split('/')[0].split(':')]
            s.reqs+=1; s.asked.append(pts[-1]); a,b=pts[0],pts[-1]
            if any(near(b,f) for f in s.fail): return r.fulfill(status=500,json={})
            if any(near(b,f) for f in s.slow): s.held.append(r); return
            return r.fulfill(json=s.way(a,b))
        return Sim.serve(s,r)
    def way(s,a,b):
        if near(b,A,40): R=[a,b] if abs(a[1])<30 else [a,(1100,a[1]),(1100,0),b]
        else: R=[a,(1100,0),(1100,-90),b] if abs(a[1])<30 else [a,(1100,a[1]),(1100,-90),b]
        R=[p for i,p in enumerate(R) if not i or math.dist(p,R[i-1])>1]; s.routeXY=R
        s.steps=[I('DEPART',R[0],street='Main')]+[I('TURN_RIGHT',p,street='Side') for p in R[1:-1]]+[I('ARRIVE',R[-1])]; return s.tt()
def mk(pw,doors=None):
    s=D(pw,[(0,0)],[]); s.asked=[]; s.held=[]
    if doors: s.ev("setDoors([{n:'Dest',d:%s}])"%json.dumps([list(ll(*d)) for d in doors]))
    return s
def dest(s): return tuple(round(v) for v in xy(*s.ev('[toPt.lat,toPt.lng]')))
def stand(s,x,y,n,kmh=0):
    for i in range(n):
        s.fix(x,y,kmh,0)
        if not s.ev('!!steps'): return i+1
def quick(pw):      # from the west A is quicker, from the south B; a saved pin at either one finds both
    for at,pin,want in (((0,0),B,A),((1100,-900),A,B),((0,0),A,A)):
        s=mk(pw,[A,B]); s.fix(*at,0,90); s.go(pin); d=dest(s); print('   from',at,'pin',pin,'-> goes to',d,'asked',len(s.asked),s.log('entrances:'),s.errs); assert near(d,want,3) and len(s.asked)==2 and not s.errs; s.close()
    s=mk(pw); s.fix(0,0,0,90); s.go(B); print('   one entrance: asked',len(s.asked)); assert len(s.asked)==1; s.close()
def answers(pw):    # one fails, one is slow, both fail
    s=mk(pw,[A,B]); s.fail=[A]; s.fix(0,0,0,90); s.go(B); print('   A fails -> ',dest(s),s.log('entrances:')); assert near(dest(s),B,3); s.close()
    s=mk(pw,[A,B]); s.slow=[A]; s.fix(0,0,0,90); la,lo=ll(*B); s.ev(f"(function(){{toPt=L.latLng({la},{lo});toEl.value='Dest';go()}})()"); s.pg.wait_for_timeout(200); s.tick(4); s.pg.wait_for_timeout(200); print('   A slow -> on after 4 s',s.ev('!!steps'),dest(s)); assert s.ev('!!steps') and near(dest(s),B,3)
    for r in s.held:
        try: r.fulfill(json=s.way((0,0),A))
        except Exception: pass
    s.tick(2); assert near(dest(s),B,3) and not s.errs; s.close()
    s=mk(pw,[A,B]); s.fail=[A,B]; s.fix(0,0,0,90); s.ev(f"(function(){{toPt=L.latLng({la},{lo});toEl.value='Dest';go()}})()"); s.pg.wait_for_timeout(200); s.tick(14); s.pg.wait_for_timeout(200); print('   both fail: steps',s.ev('!!steps'),'routing',s.ev('routing'),s.errs); assert not s.ev('routing') and not s.errs; s.close()
def parked(pw):     # his case: pin at B, he parks at A side, the turn still ahead; then the card, and the next trip goes to the new entrance
    s=mk(pw); s.fix(0,0,0,90); s.go(B); s.drive([(0,0),(1030,0)],40); s.ev("0"); q=(1040,-45); s.drive([(1030,0),q],12); n=stand(s,*q,110); print('   stands 45 m from the pin, turn ahead: ended after',n,'s',s.log('arrived:')); assert n and 60<n<95
    t=s.pg.evaluate("(document.querySelector('.door-ask')||{}).textContent||''"); print('   card:',t); assert 'another entrance of Dest' in t; s.pg.screenshot(path='/tmp/v128_card.png')
    s.pg.click('#door-yes'); s.tick(1); l=s.ev('getDoors()'); print('   saved',len(l[0]['d']),s.pg.evaluate("document.getElementById('results').textContent")[:90]); a=xy(*l[0]['d'][1]); print('   saved',round(math.dist(a,q)),'m from the car'); assert len(l)==1 and len(l[0]['d'])==2 and math.dist(a,q)<8
    s.drive([(1040,0),(300,0),(0,0)],60); s.asked=[]; s.go(B); print('   next trip goes to',dest(s),'asked',len(s.asked)); assert len(s.asked)==2; s.close()
    s=mk(pw); s.fix(0,0,0,90); s.go(B); s.drive([(0,0),(1030,0),q],40); stand(s,*q,80); s.pg.click('#door-no'); s.drive([(1040,0),(0,0)],60); s.go(B); s.drive([(0,0),(1030,0),q],40); stand(s,*q,95); c=s.pg.evaluate("!!document.querySelector('.door-ask')"); print('   after No, asked again:',c); assert not c and not s.errs; s.close()
def closedx(pw):    # closes the trip himself, parked close by
    for q,secs,want in (((1040,-45),30,True),((400,0),30,False),((1040,-45),5,False)):
        s=mk(pw); s.fix(0,0,0,90); s.go(B); s.drive([(0,0),(min(q[0],1030),0),q],40); stand(s,*q,secs); s.pg.evaluate("document.getElementById('clear').click()"); s.tick(1); c=s.pg.evaluate("!!document.querySelector('.door-ask')"); print('   X at',q,'after',secs,'s: card',c,s.errs); assert c==want and not s.errs; s.close()
def arrive(pw):     # both entrances known: pulls in at the other one = arrived; driving past it = not; a robot close by = not
    s=mk(pw,[A,B]); s.fix(1100,-900,0,0); s.go(B); assert near(dest(s),B,3); s.fail=[A]; s.drive([(1100,-900),(1100,0),(960,0)],40); on=s.ev('!!steps'); s.drive([(960,0),(990,0)],8); print('   still on past it at 40 km/h',on,'| slow at the other entrance, ended',not s.ev('!!steps'),[r['text'] for r in s.said()][-1]); assert on and not s.ev('!!steps'); s.close()
    s=mk(pw,[A,B]); s.fix(1100,-900,0,0); s.go(B); s.fail=[A]; s.drive([(1100,-900),(1100,-95),(1100,0),(1000,0),(700,0)],50); print('   drove past the other entrance at 50: on',s.ev('!!steps'),dest(s)); assert s.ev('!!steps'); s.close()
    s=mk(pw); s.fix(0,0,0,90); s.go(B); s.drive([(0,0),(1040,0)],40); q=(1040,-40); n=stand(s,*q,60); print('   robot 60 s, 50 m from the pin: ended',n); assert n is None; s.close()
def screens(pw):    # long press, Bookmarks, copy and paste settings
    s=mk(pw); s.fix(0,0,0,90); la,lo=ll(*B); s.ev(f"savePlace('Hall',{la},{lo})"); p,q=ll(*A)
    s.ev(f"(map.fire('contextmenu',{{latlng:L.latLng({p},{q})}}),0)"); s.tick(1); print('  ',s.pg.inner_text('#pin-door')); s.pg.screenshot(path='/tmp/v128_pin.png'); s.pg.click('#pin-door'); s.tick(1); assert len(s.ev('getDoors()')[0]['d'])==2
    x=s.ev('exportSettings()'); s.ev('localStorage.removeItem(DOORS_KEY)'); print('   import',s.ev('importSettings(%s)'%json.dumps(x)),len(s.ev('getDoors()'))); assert len(s.ev('getDoors()')[0]['d'])==2
    s.ev('openBookmarks()'); s.tick(1); s.pg.screenshot(path='/tmp/v128_marks.png'); print('  ',s.pg.inner_text('.door-row')); b=s.pg.locator('.door-row button'); b.click(); b.click(); s.tick(1); assert not s.ev('getDoors()') and len(s.ev('getPlaces()'))==1 and not s.errs
    s.ev(f"(map.fire('contextmenu',{{latlng:L.latLng({ll(5000,0)[0]},{ll(5000,0)[1]})}}),0)"); assert not s.pg.locator('#pin-door').count(); print('   far from every place: no button'); s.close()
    s=mk(pw); s.ev("localStorage.setItem(DOORS_KEY,'[{\"n\":\"x\"},5,null,{\"n\":\"y\",\"d\":[[null,1]]}]')"); s.fix(0,0,0,90); s.go(B); print('   broken data: route on',s.ev('!!steps'),s.errs); assert not s.errs; s.close()
def others(pw):     # the shop next door, a renamed place, a saved place reached at its other entrance, walking off, rough GPS, a very long name
    s=mk(pw,[A,B]); g=lambda x,y,n: s.ev("doorsOf(L.latLng(%r,%r),%s).length"%(*ll(x,y),json.dumps(n))); o=[g(1011,0,'Other shop'),g(1000,0,'New name'),g(1060,-130,'Dest, Cape Town'),g(1005,0,'Dropped pin'),g(5000,0,'Dest')]; print('   entrances found',o); assert o==[1,2,3,2,1]
    s.ev("savePlace('Dest',%r,%r)"%ll(*B)); s.fix(0,0,0,90); s.go(B); s.drive([(0,0),(995,0)],40); assert not s.ev('!!steps'); c=s.pg.evaluate("document.getElementById('results').textContent"); print('   card at the other entrance of a saved place:',repr(c)); assert not c; s.close()
    s=mk(pw); s.fix(0,0,0,90); s.go(B); s.drive([(0,0),(970,0)],20)
    for i in range(12): s.fix(970,0,0,90)
    for i in range(25): s.fix(970+i*1.2,-i*.3,4,90)
    p=s.ev('doorSpot(toPt,"Dest")'); a=xy(p['lat'],p['lng']); print('   walked off 30 m: spot',round(math.dist(a,(970,0))),'m from the car'); assert math.dist(a,(970,0))<8; s.close()
    s=mk(pw); s.fix(0,0,0,90); s.go(B); s.drive([(0,0),(920,0)],20)
    for i in range(6): s.fix(920,0,0,90)
    s.drive([(920,0),(985,0)],6)
    for i in range(10): s.fix(985,0,0,90)
    p=s.ev('standLL'); a=xy(p['lat'],p['lon']); print('   stop, then creeping into the parking: spot',round(math.dist(a,(985,0))),'m from the car'); assert math.dist(a,(985,0))<16; s.close()
    s=mk(pw); s.fix(0,0,0,90); s.go(B); s.drive([(0,0),(1020,0)],40)
    for i in range(20): s.fix(1020,0,40,90,300,True); s.tick(5)
    print('   rough fixes while driving, still on:',s.ev('!!steps')); assert s.ev('!!steps'); s.close()
    s=mk(pw); s.ev("setDoors([{n:'W'.repeat(150),d:%s}])"%json.dumps([list(ll(*A)),list(ll(*B))])); s.fix(0,0,0,90); s.ev('openBookmarks()'); s.tick(1); b=s.pg.locator('.door-row button').bounding_box(); print('   long name: cross at',round(b['x']+b['width'])); assert b['x']+b['width']<=390 and not s.errs; s.close()
if __name__=='__main__':
    with sync_playwright() as pw:
        for f in [globals()[x] for x in sys.argv[2:] or ('quick','answers','parked','closedx','arrive','screens','others')]:
            print('==',f.__name__,flush=True)
            try: f(pw)
            except AssertionError as e: print('   FAILED',repr(e)[:200],__import__('traceback').format_exc().splitlines()[-3][:160])
    print('END')
