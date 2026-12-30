"""python3 twice.py <ota folder> [case ...]: a street driven in and out again, the destination across a divided road, a new route that starts on top of a turn, and "Stop reached" before the next turn. v130"""
import sys; sys.path[:0]=[__import__('os').path.dirname(__import__('os').path.abspath(__file__))]
from cases import *
from urllib.parse import unquote
OLD='old' in sys.argv[1]
def way(i,n,g,h='residential',**k): return {'type':'way','id':i,'tags':dict({'highway':h,'name':n,'maxspeed':'60'},**k),'geometry':[dict(lat=ll(*p)[0],lon=ll(*p)[1]) for p in g]}
def dense(a,b,n): return [(a[0]+(b[0]-a[0])*i/n,a[1]+(b[1]-a[1])*i/n) for i in range(n+1)]
def neg(s): return [x for x in s.log('trip:') if re.search(r' in -\d+ m',x)]
def pick(s,*p):
    for i,(x,y) in enumerate(p): la,lo=ll(x,y); s.ev(f"(function(){{addStop();var t=stops[{i}];t.pt=L.latLng({la},{lo});t.input.value='Stop{i}'}})()")
def out(pw):       # 30 Dec 16:37: a long straight without points on the way in; the way home uses the same street, 12 m beside it and full of points
    IN=[(0,0),(0,-420),(-500,-420)]; HOME=[(-500,-900),(12,-900)]+dense((12,-900),(12,400),60)+[(900,400)]
    for k in (25,40,60):
        s=Sim(pw,IN+HOME,[I('DEPART',(0,0),street='Long'),I('TURN_RIGHT',(0,-420),street='Side'),I('WAYPOINT_REACHED',(-500,-420)),I('TURN_LEFT',(-500,-900),street='Back'),I('TURN_LEFT',(12,-900),street='Long'),I('TURN_RIGHT',(12,400),street='Home Road'),I('ARRIVE',(900,400))])
        s.osm=[way(1,'Long',[(0,600),(0,-1200)]),way(2,'Side',[(0,-420),(-900,-420)]),way(3,'Back',[(-900,-900),(400,-900)])]
        s.fix(0,0,0,180); pick(s,(-500,-420)); s.go((900,400)); n=s.reqs; s.drive([(0,0),(0,-420),(-440,-420)],k); r=s.log('reroute:')
        print('  ',k,'km/h | asked again',s.reqs-n,[x[:75] for x in r],'| turns behind the car in the log',len(neg(s)),[x['text'] for x in s.said()][1:4],s.errs)
        assert OLD or (not r and not neg(s) and not s.errs); s.close()
def short(pw):     # Odin: the pickup only 40 m into the side street, so a point of the way home lies close by
    for L,D,o,k in ((420,40,14,20),(420,40,24,30),(700,45,18,30)):
        R=[(0,0),(0,-L),(-D,-L),(-D,-L-o)]+dense((o,-L-o),(o,400),int((L+400+o)/22))+[(900,400)]
        s=Sim(pw,R,[I('DEPART',(0,0),street='Long'),I('TURN_RIGHT',(0,-L),street='Side'),I('WAYPOINT_REACHED',(-D,-L)),I('TURN_LEFT',(o,-L-o),street='Long'),I('TURN_RIGHT',(o,400),street='Home Road'),I('ARRIVE',(900,400))])
        s.osm=[way(1,'Long',[(0,600),(0,-1200)]),way(2,'Side',[(0,-L),(-900,-L)]),way(4,'Long',[(o,600),(o,-1200)])]
        s.fix(0,0,0,180); pick(s,(-D,-L)); s.go((900,400)); s.drive([(0,0),(0,-L),(-D+20,-L)],k); r=s.log('reroute:'); print('  ',L,D,o,k,'| reroutes',len(r),'| behind',len(neg(s)),s.errs); assert OLD or (not r and not neg(s) and not s.errs); s.close()
def across(pw):    # the destination is on the other side of a divided road: passing it on the way to the U-turn is not arrived; stopping there is
    R=[(0,0)]+dense((0,0),(1200,0),12)[1:]+dense((1200,14),(800,14),4)
    S=[I('DEPART',(0,0),street='Out'),I('MAKE_UTURN',(1200,0),street='Back'),I('ARRIVE',(800,14))]
    for nm,p,want in (('drives on to the U-turn',R[:13],True),('all of it',R,False)):
        s=Sim(pw,R,S); s.fix(0,0,0,90); s.go((800,14)); s.drive(p,50); on=s.ev('!!steps'); x=s.ev('lastLatLng.lng'); print('  ',nm,'| trip on',on,'at',round((x-LON)*KX),[q['text'] for q in s.said()][-3:],s.errs); assert OLD or (on==want and not s.errs); s.close()
    s=Sim(pw,R,S); s.fix(0,0,0,90); s.go((800,14)); s.drive([(0,0),(780,0)],50)
    for i in range(4): s.fix(790+i,0,8,90)
    print('   slows down there | trip on',s.ev('!!steps')); assert not s.ev('!!steps'); s.close()
def missed(pw):    # Odin: the next side street 65 m after the one he missed
    for k in (40,60,70):
        s=Miss(pw,[(0,0)],[]); s.asked=[]; s.at=0; s.osm=[way(1,'Main',[(-300,0),(7000,0)])]+[way(10+c,'Cross %d'%c,[(c,60),(c,-300)]) for c in Miss.X]; s.fix(0,0,0,90); s.tick(4); s.go((6000,-300)); x=0
        while x<2500: s.at=x; s.fix(x,0,k,90); x+=k/3.6
        n=[c-at for a,c,at in s.asked[1:]]; print('  ',k,'km/h | metres to the first turn of each new route',n,s.errs); assert OLD or (min(n)>=35 and not s.errs); s.close()
def home(pw):      # Odin: home along the same streets: his place on the route must not go back to the way in (km and time left)
    for D,seg,far in ((400,1,0),(400,10,250)):
        L=600; IN=[(0,0),(0,-L)]+dense((0,-L),(-D,-L),seg)[1:]
        s=Sim(pw,IN+IN[::-1][1:]+[(900,0)],[I('DEPART',(0,0),street='Long'),I('TURN_RIGHT',(0,-L),street='Side'),I('WAYPOINT_REACHED',(-D,-L)),I('MAKE_UTURN',(-D,-L),street='Side'),I('TURN_LEFT',(0,-L),street='Long'),I('TURN_RIGHT',(0,0),street='Home'),I('ARRIVE',(900,0))])
        s.fix(0,0,0,180); pick(s,(-D,-L)); s.go((900,0)); s.drive(IN,40)
        for i in range(10): s.fix(-D,-L,0,270)
        if far: s.drive([(-D,-L),(-D+far,-L)],8)
        s.drive([(-D+far,-L),(0,-L),(0,-100)],40); a=s.ev('Math.round(carOnRoute(lastLatLng.lat,lastLatLng.lng).along)'); f=s.ev('tripFrac'); print('   at',a,'(want 1900) | share left',round(f,2),'(want 0.34)',s.log('reroute:'),s.errs); assert OLD or (abs(a-1900)<30 and .3<f<.45 and not s.log('reroute:') and not s.errs); s.close()
def opposite(pw):  # Odin: parks opposite the destination, 40 and 55 m past it, U-turn 500 m on: the trip still ends
    R=[(0,0)]+dense((0,0),(1300,0),12)[1:]+dense((1300,14),(800,14),4)
    for d in (40,55):
        s=Sim(pw,R,[I('DEPART',(0,0),street='Out'),I('MAKE_UTURN',(1300,0),street='Back'),I('ARRIVE',(800,14))]); s.fix(0,0,0,90); s.go((800,14)); s.drive([(0,0),(790+d,0)],40); e=None
        for j in range(40):
            s.fix(800+d,0,0,90); s.tick(4)
            if not s.ev('!!steps'): e=j*5; break
        print('   parks',d,'m past | ended after standing',e,'s',s.errs); assert e is not None and e<=90; s.close()
def soon(pw):      # Odin: a turn 110 m after the pickup: no "In 130 metres" that "now" cuts at once
    for k in (20,45,60):
        s=Sim(pw,[(0,0),(600,0),(710,0),(710,500)],[I('DEPART',(0,0),street='Main'),I('WAYPOINT_REACHED',(600,0)),I('TURN_LEFT',(710,0),street='Up'),I('ARRIVE',(710,500))]); s.fix(0,0,0,90); pick(s,(600,0)); s.go((710,500)); s.drive([(0,0),(710,0),(710,200)],k)
        a=[(q['text'],q['cut']) for q in s.said()][2:]; print('  ',k,a,s.errs); assert OLD or (not any(c and x.startswith('In 1') for x,c in a) and any('Turn left onto Up now'==x for x,c in a)); s.close()
def corner(pw):    # 30 Dec 16:19: the same corners on the way in and on the way out: the distance of the way out was taken from the way in
    R=[(0,0),(400,0),(400,300),(150,300),(400,300),(400,0),(1200,0)]
    s=Sim(pw,R,[I('DEPART',(0,0),street='Main'),I('TURN_LEFT',(400,0),street='Up'),I('TURN_LEFT',(400,300),street='Dead End'),I('WAYPOINT_REACHED',(150,300)),I('TURN_RIGHT',(400,300),street='Up'),I('TURN_LEFT',(400,0),street='Main'),I('ARRIVE',(1200,0))])
    s.fix(0,0,0,90); pick(s,(150,300)); s.go((1200,0)); a=s.ev('steps.map(function(x){return Math.round(stepAlong(x))})'); print('   metres of each step along the route:',a); s.drive([(0,0),(400,0),(400,300),(150,300)],40); s.drive([(155,300),(400,300),(400,0),(700,0)],40)
    show(s); print('   turns behind the car in the log:',neg(s),s.log('reroute:'),s.errs); assert OLD or (all(abs(x-y)<5 for x,y in zip(a,[0,400,700,950,1200,1500,2300])) and not neg(s) and not s.errs and any(q['text']=='In 300 metres, turn left onto Main' for q in s.said())); s.close()
def tunnel(pw):    # no GPS for 1.2 km on a route that comes back along the same street: picked up at the right place
    R=[(0,0),(3000,0)]+dense((3000,0),(3000,400),10)+[(3000,415)]+dense((3000,415),(0,415),2)
    s=Sim(pw,R,[I('DEPART',(0,0),street='Main'),I('TURN_LEFT',(3000,0),street='Up'),I('TURN_LEFT',(3000,415),street='Back'),I('ARRIVE',(0,415))]); s.fix(0,0,0,90); s.go((0,415)); s.drive([(0,0),(600,0)],60); s.tick(60); s.drive([(1800,0),(2950,0)],60)
    a=s.ev('Math.round(carOnRoute(lastLatLng.lat,lastLatLng.lng).along)'); print('   at',a,'m (want about 2940)',s.log('reroute:'),s.errs); assert abs(a-2940)<40 and not s.log('reroute:'); s.close()
class Town(Sim):   # side streets every `gap` m; every answer starts where the app asked and takes the first side street 5 m or more ahead
    gap=80
    def first(s,x): return (int((x+5)//s.gap)+1)*s.gap
    def serve(s,r):
        u=r.request.url
        if '/calculateRoute/' not in u: return Sim.serve(s,r)
        x,y=[((lo-LON)*KX,(la-LAT)*KY) for la,lo in [tuple(map(float,unquote(u).split('/calculateRoute/')[1].split(':')[0].split(',')))]][0]
        s.reqs+=1; c=s.first(x); s.asked.append((round(x),c,round(s.at)))
        R=[(x,0),(c,0),(c,-300),(6000,-300)]; s.routeXY=R; s.steps=[I('DEPART',(x,0),street='Main'),I('TURN_RIGHT',(c,0),street='Cross %d'%c),I('TURN_LEFT',(c,-300),street='Back Road'),I('ARRIVE',(6000,-300))]
        return r.fulfill(json=s.tt())
class Miss(Town):
    X=[700,765,1500,1565,2300,2365,5000]
    def first(s,x): return [q for q in s.X if q>=x+5][0]
def town(pw,osm,gap=80):
    s=Town(pw,[(0,0)],[]); s.asked=[]; s.at=0; s.gap=gap; s.osm=osm; s.fix(0,0,0,90); s.tick(4); s.go((6000,-300)); return s
MAIN=[way(1,'Main',[(-300,0),(400,0)]),way(2,'Main',[(400,0),(7000,0)])]; CROSS=[way(10+i,'Cross %d'%(80*i),[(80*i,60),(80*i,-300)]) for i in range(1,25)]
def ontop(pw):     # 30 Dec 17:04: straight on past every side street: how many new routes start with a turn he is already on top of
    for k in (20,37,60):
        s=town(pw,MAIN+CROSS); x=0
        while x<1500: s.at=x; s.fix(x,0,k,90); x+=k/3.6
        near=[(c-at) for a,c,at in s.asked[1:] if c-at<25]; sil=s.log('step passed'); print('  ',k,'km/h | new routes',len(s.asked)-1,'| first turn under 25 m from the car:',near,'| metres to it',[c-at for a,c,at in s.asked[1:]],s.errs)
        assert not s.errs and len(s.asked)>3 and (OLD or not near); s.close()
def follow(pw):    # he follows the new route: no needless reroute, the turn is called, the line starts at the car
    s=town(pw,MAIN+CROSS,160); x=0
    while len(s.asked)<2: s.at=x; s.fix(x,0,40,90); x+=40/3.6
    c=s.asked[1][1]; g=s.ev('routePts.slice(0,3).map(function(p){return [p.lat,p.lon]})'); d=math.dist((x,0),((g[0][1]-LON)*KX,(g[0][0]-LAT)*KY)); n=len(s.asked); t=s.ev('routeOpts[0].distance'); s.said_=len(s.said())
    s.at=x; s.drive([(x,0),(c,0),(c,-250)],40); print('   turn at',c,'| asked from',s.asked[1],'| line starts',round(d),'m from the car | km of the trip',round(t),'line',s.ev('Math.round(routeCum[routeCum.length-1])'),'| asked again',len(s.asked)-n,[q['text'] for q in s.said()][-4:],s.errs)
    assert len(s.asked)==n and d<25 and not s.errs and any('Turn right onto Cross %d now'%c==q['text'] for q in s.said()); s.close()
def ends(pw):      # his road ends 40 m on, or no road list, or the pickup is close: asked from the car itself, as before
    def t(nm,osm,k=40,pre=None):
        s=town(pw,osm); pre and pre(s); x=0
        while len(s.asked)<2 and x<900: s.at=x; s.fix(x,0,k,90); x+=k/3.6
        a,c,at=s.asked[1]; print('  ',nm,'| car at',at,'asked from',a,s.errs); assert (abs(a-at)<=1 or (at>=112 and nm[0]=='g')) and not s.errs; s.close()
    t('no road list',[]); t('road ends just after the side street',[way(1,'Main',[(-300,0),(112,0)])]+CROSS); t('goes on under another name',[way(1,'Main',[(-300,0),(112,0)]),way(2,'Other',[(112,0),(7000,0)])]+CROSS)
def order(pw):     # 30 Dec 07:05 and 16:29: "In 200 metres, turn right ..." came before "Stop reached"
    R=[(0,0),(600,0),(800,0),(800,500)]
    s=Sim(pw,R,[I('DEPART',(0,0),street='Main'),I('WAYPOINT_REACHED',(600,0)),I('TURN_LEFT',(800,0),street='Up'),I('ARRIVE',(800,500))]); s.fix(0,0,0,90); pick(s,(600,0)); s.go((800,500)); s.drive([(0,0),(800,0),(800,200)],30); show(s)
    t=[x['text'] for x in s.said()]; a=[i for i,x in enumerate(t) if x.startswith('Stop reached')]; b=[i for i,x in enumerate(t) if 'turn left onto Up' in x]; print('   stop said at',a,'next turn at',b,s.errs)
    assert len(a)==1 and b and (OLD or a[0]<b[0]) and any('"Stop reached' in y for y in s.ev('ybShort(ybLogList(),1)')) and not s.errs; s.close()
def words(pw):     # the log says it when he switches the voice off
    s=Sim(pw,[(0,0),(9,9)],[]); s.fix(0,0,0,90); s.ev('muteEl.click()'); a=s.log('voice off'); s.ev('muteEl.click()'); print('  ',a,s.errs); assert OLD or len(a)==1; s.close()
    s=Sim(pw,[(0,0),(3000,0)],[I('DEPART',(0,0),street='Settlers Way'),I('ARRIVE',(3000,0))]); s.osm=[way(1,'Main',[(-500,0),(600,0)],'trunk',maxspeed='120'),way(2,None,[(600,0),(3000,0)],'motorway_link',maxspeed='120')]
    s.fix(0,0,0,90); pick(s,(2500,0)); s.go((3000,0)); s.tick(3); s.drive([(0,0),(900,0)],80); s.ev("(stops[0].input.value='x',stops[0].input.dispatchEvent(new Event('input')),0)"); la,lo=ll(2400,0); s.ev(f"(stops[0].pt=L.latLng({la},{lo}),go(),0)"); s.tick(2)
    a=s.log('ramp under|pickup box|go tapped'); print('  ',a,s.errs); assert OLD or (len(a)==3 and not s.errs); s.close()
if __name__=='__main__':
    bad=0
    with sync_playwright() as pw:
        for f in [globals()[x] for x in sys.argv[2:] or ('out','short','corner','home','across','opposite','soon','tunnel','ontop','missed','follow','ends','order','words')]:
            print('==',f.__name__,flush=True)
            try: f(pw)
            except AssertionError as e: bad+=1; print('   FAILED',repr(e)[:200],__import__('traceback').format_exc().splitlines()[-3][:160])
    print('END'); sys.exit(1 if bad else 0)
