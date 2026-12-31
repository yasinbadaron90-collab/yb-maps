"""python3 ahead.py <ota folder> [case ...]: the sign on a freeway ramp, a new route picked while driving or while parked, side streets driven past, usual roads per leg. v131"""
import sys; sys.path[:0]=[__import__('os').path.dirname(__import__('os').path.abspath(__file__))]
from twice import *
from arrive import road
import ways as W
OLD='old' in sys.argv[1]
class TT(Sim):     # TomTom's number for a road without one: lim(x, y)
    lim=staticmethod(lambda x,y:120)
    def serve(s,r):
        u=unquote(r.request.url)
        if 'reverseGeocode' in u:
            la,lo=map(float,re.search(r'reverseGeocode/([-\d.]+),([-\d.]+?)\.json',u).groups()); v=s.lim((lo-LON)*KX,(la-LAT)*KY)
            return r.fulfill(json={'addresses':[{'address':{'speedLimit':'%d.00KPH'%v} if v else {}}]})
        return Sim.serve(s,r)
def signs(s,path,k):
    o=[]; f=s.fix
    def g(*a,**kw): f(*a,**kw); o.append(s.ev('currentLimit'))
    s.fix=g; s.drive(path,k); s.fix=f; return o
def runs(a):        # [60,60,120] -> 60x2 120x1
    o=[]
    for v in a:
        if o and o[-1][0]==v: o[-1][1]+=1
        else: o.append([v,1])
    return ' '.join('%sx%d'%(v,n) for v,n in o)
def said(s): return [q['text'] for q in s.said() if 'limit' in q['text']]
RR=[(0,0),(2000,0),(2300,-150),(2350,-800),(2350,-1600)]
FW=[road(1,'Settlers Way','motorway',[(-500,0),(6000,0)])]; RAMP=[road(2,None,'motorway_link',[(2000,0),(2300,-150),(2330,-500)]),road(3,None,'motorway_link',[(2330,-500),(2350,-800)]),road(4,'Exit Road','primary',[(2350,-800),(2350,-3000)],maxspeed='60')]
def ramp120(pw):   # 31 Dec 07:12: 120 stayed 45 s on the ramp, TomTom says 120 there
    for f,nm in ((lambda x,y:120,'TomTom says 120'),(lambda x,y:None,'TomTom has none')):
        s=TT(pw,RR,[I('DEPART',(0,0),street='Settlers Way'),I('TAKE_EXIT',(2000,0),exitNumber='15',street='Exit Road',turnAngleInDecimalDegrees=20),I('ARRIVE',(2350,-1600))]); s.lim=f; s.osm=FW+RAMP
        s.fix(0,0,0,90); s.go((2350,-1600)); s.tick(3); a=signs(s,[(0,-4),(1990,-4)],80); b=signs(s,[(2000,-4)]+RR[2:],60); w=b.count(120); print('  ',nm,'| freeway',sorted(set(map(str,a[8:]))),'| seconds of 120 on the ramp',w,'| end',b[-1],said(s),s.log('ramp: '),s.errs)
        assert not s.errs and set(a[8:])=={120} and (OLD or w<=8) and b[-1]==60; s.close()
def passes(pw):    # past ramps that TomTom calls 120: the freeway's sign never moves
    s=TT(pw,[(0,0),(6000,0)],[I('DEPART',(0,0),street='Settlers Way'),I('ARRIVE',(6000,0))]); s.osm=FW+[road(20+i,None,'motorway_link',[(900+1200*i,-30),(950+1200*i,-12),(1150+1200*i,-12),(1200+1200*i,-60)]) for i in range(4)]
    s.fix(0,0,0,90); s.go((6000,0)); s.tick(3); a=signs(s,[(0,-8),(5500,-8)],80); print('  ',sorted(set(map(str,a[8:]))),said(s),s.log('ramp: '),s.errs); assert set(a[8:])=={120} and set(said(s))<={'Speed limit 120'} and not s.log('ramp: ') and not s.errs; s.close()
def joins(pw):     # onto the freeway: 60, then "?" or 60 on the ramp, 120 once on the freeway, said once
    P=[(-900,-400),(-300,-400),(0,-60),(500,-14),(700,0),(4000,0)]
    s=TT(pw,P,[I('DEPART',P[0],street='On Road'),I('KEEP_LEFT',P[1],street='Settlers Way'),I('ARRIVE',P[-1])]); s.osm=FW+[road(5,'On Road','primary',[(-2000,-400),(-300,-400)],maxspeed='60'),road(6,None,'motorway_link',P[1:5])]
    s.fix(-900,-400,0,90); s.go(P[-1]); s.tick(3); a=signs(s,P[:5]+[(2500,0)],70); print('  ',runs(a),said(s),s.errs); assert a[-1]==120 and said(s).count('Speed limit 120')==1 and not s.errs; s.close()
def loop(pw):      # a ramp that runs beside the freeway again: no 120 said on it
    P=[(0,0),(1000,0),(1200,-80),(1300,-25),(1700,-25),(1800,-300),(1800,-1500)]
    s=TT(pw,P,[I('DEPART',(0,0),street='Settlers Way'),I('TAKE_EXIT',(1000,0),street='Exit Road',turnAngleInDecimalDegrees=20),I('ARRIVE',P[-1])]); s.osm=FW+[road(2,None,'motorway_link',P[1:6]),road(4,'Exit Road','primary',P[5:]+[(1800,-3000)],maxspeed='60')]
    s.fix(0,0,0,90); s.go(P[-1]); s.tick(3); s.drive(P[:3],60); n=len(said(s)); a=signs(s,P[2:],50); print('  ',runs(a),said(s),s.errs); assert (OLD or (120 not in a[4:] and 'Speed limit 120' not in said(s)[n:])) and a[-1]==60 and not s.errs; s.close()
def beside(pw):    # the route goes straight on, a slip lane without a number (TomTom 40) lies nearer for 12 s, a turn is near: the sign stays
    for take in (False,True):
        Q=[(0,0),(1500,0),(1500,-600)] if not take else [(0,0),(700,0),(760,-12),(1000,-12),(1100,-200),(1100,-900)]
        s=TT(pw,Q,[I('DEPART',(0,0),street='Main'),I('TURN_RIGHT' if not take else 'KEEP_RIGHT',Q[1],street='Side'),I('ARRIVE',Q[-1])]); s.lim=lambda x,y:40
        s.osm=[road(1,'Main','primary',[(-500,0),(5000,0)],maxspeed='80'),road(2,None,'primary_link',[(700,0),(760,-12),(1000,-12),(1100,-200)]),road(3,None,'primary_link',[(1230,0),(1245,-9),(1400,-9),(1440,-60)]),road(4,'Side','primary',[(1500,0),(1500,-900)],maxspeed='60'),road(5,'Down','primary',[(1100,-200),(1100,-1500)],maxspeed='60')]
        s.fix(0,0,0,90); s.go(Q[-1]); s.tick(3); a=signs(s,[(0,-7),(1430,-7)] if not take else Q[:5],45); print('   takes the slip lane' if take else '   goes straight on',runs(a[8:]),said(s),s.errs); assert not s.errs and (OLD or ((40 in a) if take else set(a[8:])=={80})); s.close()
def creep(pw):     # Odin: no GPS speed at all, or creeping out at 4 km/h: "now" must still come
    for nm,k in (('no GPS speed',None),('creeping at 4 km/h',4)):
        s=Sim(pw,[(0,0),(60,0),(60,600)],[I('DEPART',(0,0),street='Main'),I('TURN_LEFT',(60,0),street='Up'),I('ARRIVE',(60,600))])
        def f(x,y,h):
            la,lo=ll(x,y); s.pg.evaluate('([a,o,v,h])=>window.__ok({coords:{latitude:a,longitude:o,speed:v,heading:h,accuracy:5},timestamp:Date.now()})',[la,lo,None if k is None else k/3.6,h]); s.tick(1)
        f(0,0,90); s.go((60,600)); a=[q['text'] for q in s.said()]
        for i in range(50): f(min(60,i*1.2),0,90)
        b=[q['text'] for q in s.said()]; print('  ',nm,'| at the start:',a,'| then:',b[len(a):],s.errs); assert b.count('Turn left onto Up now')==1 and not s.errs; s.close()
def rural(pw):     # Odin: a primary road with its own 100, a slip lane 12 m beside it that TomTom calls 100, no route: the 100 stays
    s=TT(pw,[(0,0),(9,9)],[]); s.lim=lambda x,y:100; s.osm=[road(1,'Main','primary',[(-500,0),(5000,0)],maxspeed='100'),road(2,None,'primary_link',[(500,0),(560,-12),(900,-12),(1000,-200)])]
    s.fix(0,0,0,90); s.tick(4); a=signs(s,[(0,-7),(1400,-7)],80); print('  ',runs(a),said(s),s.errs); assert set(a[8:])=={100} and not s.errs; s.close()
def standing(pw):  # 31 Dec 17:58: parked 56 m before the first turn: "now" was said a minute before he drove off, and not again
    for kmh0 in (0,30):
        s=Sim(pw,[(0,0),(56,0),(56,600)],[I('DEPART',(0,0),street='Main'),I('TURN_LEFT',(56,0),street='Up'),I('ARRIVE',(56,600))]); s.fix(-8,0,kmh0,90); s.fix(0,0,kmh0,90); s.go((56,600))
        if not kmh0:
            for i in range(20): s.fix(0,0,0,90)
        a=[q['text'] for q in s.said()]; s.drive([(0,0),(56,0),(56,80)],18); b=[q['text'] for q in s.said()]; print('   parked' if not kmh0 else '   driving','| before:',a,'| after:',b[len(a):],s.errs); assert not s.errs and b.count('Turn left onto Up now')==1 and (OLD or ('Turn left onto Up now' in a)==bool(kmh0)); s.close()
class Pick(Sim):   # without a direction TomTom answers with a U-turn, with one it goes on
    asked=()
    def serve(s,r):
        u=unquote(r.request.url)
        if '/calculateRoute/' not in u: return Sim.serve(s,r)
        x=(float(u.split('/calculateRoute/')[1].split(':')[0].split(',')[1])-LON)*KX; h=re.search(r'vehicleHeading=(\d+)',u); s.asked=list(s.asked)+[(round(x),h and int(h.group(1)))]
        if h: s.routeXY=[(x,0),(1000,0),(1000,300),(-800,300)]; s.steps=[I('DEPART',(x,0),street='Main'),I('TURN_LEFT',(1000,0),street='Up'),I('TURN_LEFT',(1000,300),street='Back'),I('ARRIVE',(-800,300))]
        else: s.routeXY=[(x,0),(x+30,0),(x+30,8),(-800,8),(-800,300)]; s.steps=[I('DEPART',(x,0),street='Main'),I('MAKE_UTURN',(x+30,0),street='Main'),I('TURN_RIGHT',(-800,8),street='Far'),I('ARRIVE',(-800,300))]
        return r.fulfill(json=s.tt())
def newpick(pw):   # 31 Dec 17:37: a new route picked at 35 km/h
    for k in (35,0):
        s=Pick(pw,[(0,0)],[]); s.osm=[way(1,'Main',[(-900,0),(3000,0)])]; x=0; s.fix(0,0,k,90); s.tick(4)
        for i in range(5): x+=k/3.6; s.fix(x,0,k,90)
        s.go((-800,300)); n=len(s.asked); f=s.asked[0]
        if k: s.drive([(x,0),(1000,0),(1000,250)],k)
        print('  ',k,'km/h | asked at',f,'car at',round(x),'| asked again',len(s.asked)-n,[q['text'] for q in s.said()][:4],s.log('asked \\d+ m|route set')[:2],s.errs)
        assert not s.errs and (OLD or (len(s.asked)==n and (f[1]==90 and f[0]-x>=33 and 'Make a U-turn now' not in [q['text'] for q in s.said()] if k else f[1] is None and abs(f[0]-x)<2))); s.close()
def pastby(pw):    # 30 and 31 Dec: past three side streets in a row after a pickup, "Turn left now" at each one
    for k in (22,30,45):
        s=town(pw,MAIN+CROSS,120); s.osm=MAIN+CROSS; x=0
        while x<1300: s.at=x; s.fix(x,0,k,90); x+=k/3.6
        n=[c-at for a,c,at in s.asked[1:]]; now=sum(q['text'].endswith(' now') for q in s.said()); print('  ',k,'km/h | new routes',len(n),'| metres to their first turn',n,'| "now" calls he drives past',now,s.log('passed by')[:2],s.errs); assert not s.errs and (OLD or (now<=7 and min(n)>=25)); s.close()
def takes(pw):     # he passes two, then takes the turn of the third route: called, no reroute after it
    s=town(pw,MAIN+CROSS,120); x=0
    while len(s.asked)<4: s.at=x; s.fix(x,0,35,90); x+=35/3.6
    c=s.asked[-1][1]; n=len(s.asked); s.at=x; s.drive([(x,0),(c,0),(c,-250)],35); t=[q['text'] for q in s.said()][-5:]; print('   turn at',c,'car at',round(x),t,'| asked again',len(s.asked)-n,s.errs); assert len(s.asked)==n and 'Turn right onto Cross %d now'%c in t and not s.errs; s.close()
def shortroad(pw): # his road ends 90 m on: asked less far ahead, never past the end or past the destination
    s=town(pw,[way(1,'Main',[(-300,0),(500,0)])]+CROSS,120); x=0
    while x<480: s.at=x; s.fix(x,0,30,90); x+=30/3.6
    print('  ',s.asked,s.errs); assert all(a<=500 for a,c,at in s.asked) and not s.errs; s.close()
def legs(pw):      # 31 Dec 12:30: the usual road led to the pickup; leaving the other leg must not switch his usual roads off for the way home
    F1=[(0,0),(1000,0),(1000,1000),(2000,1000)]; O1=[(0,0),(400,0),(400,1000),(2000,1000)]; F2=[(2000,1000),(3000,1000),(3000,2000)]
    rt=W.Router([F1,O1,F2,[(3000,1000),(4000,1000),(4000,2000),(3000,2000)]]); s=W.start(pw,rt); W.trip(s,O1); W.trip(s,O1); la,lo=ll(2000,1000)
    s.fix(0,0,0,90); s.fix(0,0,0,90); s.ev(f"(function(){{addStop();var t=stops[0];t.pt=L.latLng({la},{lo});t.input.value='Ann'}})()"); s.go((3000,2000)); u=s.ev('!!routeOpts[routeSel].usual'); s.drive(O1,50); s.drive([(2000,1000),(3000,1000),(3250,1000)],50); p=s.ev('waysPaused'); r=s.log(' reroute: '); print('   usual',u,'| reroutes',len(r),'| usual roads switched off for this leg:',p,s.errs); assert u and len(r)>=1 and (OLD or not p) and not s.errs; s.close()
def logline(pw):
    s=Sim(pw,[(0,0),(3000,0)],[I('DEPART',(0,0),street='Main'),I('ARRIVE',(3000,0))]); s.fix(0,0,0,90); pick(s,(1500,0)); s.go((3000,0)); a=s.log('route set'); print('  ',a,s.errs); assert OLD or ('pickups 1, 3.0 km in a straight line, answer in' in a[0]); s.close()
if __name__=='__main__':
    bad=0
    with sync_playwright() as pw:
        for f in [globals()[x] for x in sys.argv[2:] or ('ramp120','passes','joins','loop','beside','rural','standing','creep','newpick','pastby','takes','shortroad','legs','logline')]:
            print('==',f.__name__,flush=True)
            try: f(pw)
            except AssertionError as e: bad+=1; print('   FAILED',repr(e)[:200],__import__('traceback').format_exc().splitlines()[-3][:160])
            except Exception as e: bad+=1; print('   ERROR',repr(e)[:300])
    print('END'); sys.exit(1 if bad else 0)
