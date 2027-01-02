"""python3 ways.py <folder with the android-ota files> learn origins once refuse refuse2 refuse3 stops paused cams"""
from cases import *
from urllib.parse import unquote
def dens(R,st=25):
    o=[R[0]]
    for a,b in zip(R,R[1:]):
        n=max(1,int(math.dist(a,b)/st)); o+=[(a[0]+(b[0]-a[0])*i/n,a[1]+(b[1]-a[1])*i/n) for i in range(1,n+1)]
    return o
xy=lambda la,lo:((lo-LON)*KX,(la-LAT)*KY)
def near(p,R):
    best=(1e9,0,None)
    for i,(a,b) in enumerate(zip(R,R[1:])):
        L=math.dist(a,b) or 1; t=max(0,min(1,((p[0]-a[0])*(b[0]-a[0])+(p[1]-a[1])*(b[1]-a[1]))/L/L)); q=(a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t); d=math.dist(p,q)
        if d<best[0]: best=(d,i,q)
    return best
def turns(R):   # corners -> instructions
    out=[I('DEPART',R[0],street='S')]
    for a,b,c in zip(R,R[1:],R[2:]):
        x=(b[0]-a[0])*(c[1]-b[1])-(b[1]-a[1])*(c[0]-b[0])
        if abs(x)>.35*math.dist(a,b)*math.dist(b,c): out.append(I('TURN_LEFT' if x>0 else 'TURN_RIGHT',b,street='R%d'%round(b[0])))
    return out
class Router:
    """GET: first road list whose line is within 30 m of the start, cut there. POST: the road through the points sent."""
    def __init__(s,roads,usualsec=None,bad=None): s.roads=roads; s.posts=[]; s.gets=0; s.usualsec=usualsec; s.bad=bad
    def leg(s,a,b,pts=None):
        if pts: R=[pts[0]]+[p for q,p,n in zip(pts,pts[1:],pts[2:]) if abs((p[0]-q[0])*(n[1]-p[1])-(p[1]-q[1])*(n[0]-p[0]))>.05*math.dist(q,p)*math.dist(p,n)]+[pts[-1]]
        else:
            c=[(near(a,R)[0]+near(b,R)[0]*1,i) for i,R in enumerate(s.roads) if near(a,R)[0]<30 and near(b,R)[0]<60]
            if not c: raise Exception('no road %s %s'%(a,b))
            R=s.roads[min(c,key=lambda x:(x[1]))[1]]; na,nb=near(a,R),near(b,R); R=[na[2]]+R[na[1]+1:nb[1]+1]+[nb[2]]
        return [p for i,p in enumerate(R) if i==0 or math.dist(p,R[i-1])>.5]
    def __call__(s,u,post):
        pts=[xy(*map(float,p.split(','))) for p in unquote(u).split('calculateRoute/')[1].split('/json')[0].split(':')]
        if post:
            s.posts.append(1)
            if s.bad=='500': return {}
            sp=[xy(p['latitude'],p['longitude']) for p in post['supportingPoints']]
            if s.bad=='other': sp=[(x,y+300) for x,y in sp]
            legs=[s.leg(pts[0],pts[1],sp)]
        else: s.gets+=1; legs=[s.leg(a,b) for a,b in zip(pts,pts[1:])]
        P=lambda p:dict(zip(('latitude','longitude'),ll(*p))); ins=[]
        for k,R in enumerate(legs):
            ins+=turns(R)[(1 if k else 0):]+[I('ARRIVE' if k==len(legs)-1 else 'WAYPOINT_REACHED',R[-1])]
        n=sum(math.dist(a,b) for R in legs for a,b in zip(R,R[1:])); t=int(n/14)
        if post and s.usualsec is not None: t=s.usualsec
        return {'routes':[{'summary':{'lengthInMeters':int(n),'travelTimeInSeconds':t},'legs':[{'points':[P(p) for p in dens(R)]} for R in legs],'guidance':{'instructions':[dict(i,point=P(i['xy'])) for i in ins]},'sections':[]}]}
FAST=[(0,0),(1000,0),(1000,1000),(2000,1000)]; OWN=[(0,0),(400,0),(400,1000),(2000,1000)]
END=(2000,1000)
def start(pw,rt,**k):
    s=Sim(pw,FAST,[I('DEPART',(0,0)),I('ARRIVE',END)]); s.router=rt; return s
def trip(s,path,end=END,kmh=50):
    s.fix(*path[0],0,90); s.fix(*path[0],0,90); s.go(end); w=s.ev("!!(routeOpts[routeSel]||{}).usual"); n0=len(s.log(' reroute: ')); s.drive(path,kmh); s.tick(2)
    s.ev("(function(){if(steps)clearRoute();resetStops();toPt=null;toEl.value='';resultsEl.innerHTML=''})()"); return 'usual' if w else 'fast',len(s.log(' reroute: '))-n0
def info(s): return s.ev('waysList().map(function(w){return [Math.round(lineLen(w.line)),w.d]})')
def paused(pw):
    rt=Router([FAST,OWN]); s=start(pw,rt); trip(s,OWN); trip(s,OWN)
    s.fix(0,0,0,90); s.go(END); k=len(rt.posts); print('  usual',s.ev('!!routeOpts[routeSel].usual')); s.drive([(0,0),(1000,0),(1000,600)],60); print('  left the usual road: extra usual requests',len(rt.posts)-k,'paused',s.ev('waysPaused'),s.log(' reroute: ')[-1:][0][:80],s.errs); s.close()
def learn(pw):
    rt=Router([FAST,OWN]); s=start(pw,rt)
    for i in range(3): print('  trip',i+1,trip(s,OWN),'posts',len(rt.posts))
    print('  ',info(s),s.log('usual roads'),s.errs); print('  said',[r['text'] for r in s.said() if 'Route set' in r['text']])
    s.close()
def origins(pw):  # two different starts, same own turn near home, third start new
    H=(3000,0); mk=lambda st:([*st,(2000,0),(3000,0)],[*st,(2000,0),(2400,0),(2400,-150),(3000,-150),(3000,0)])
    A,B,C=mk([(0,0)]),mk([(1000,800),(1000,0)]),mk([(1500,-900),(1500,0)])
    rt=Router([A[0],B[0],C[0],A[1],B[1],C[1]]); s=start(pw,rt)
    for nm,x in (('A',A),('B',B),('C',C)): print('  from',nm,trip(s,x[1],H))
    print('  ',info(s),s.log('usual roads')[-1:],s.errs); s.close()
def refuse(pw): ref(pw,0)
def refuse2(pw): ref(pw,1)
def refuse3(pw): ref(pw,2)
def ref(pw,ix):
    for nm,k in ((('usual 10 min slower',dict(usualsec=900)),('broken answer',dict(bad='500')),('another road',dict(bad='other')))[ix],):
        rt=Router([FAST,OWN]); s=start(pw,rt); trip(s,OWN); trip(s,OWN); rt.usualsec=k.get('usualsec'); rt.bad=k.get('bad'); print('  ',nm,trip(s,FAST),s.log('usual roads')[-1:],[r['text'] for r in s.said() if 'Route set' in r['text']][-1:]); s.close()
def once(pw):  # a single detour, and the two drives go different ways
    O2=[(0,0),(700,0),(700,1000),(2000,1000)]; rt=Router([FAST,OWN,O2]); s=start(pw,rt); print('  ',trip(s,OWN),trip(s,O2),trip(s,FAST)); s.close()
def stops(pw):
    rt=Router([FAST+[(3000,1000)],OWN+[(3000,1000)]]); s=start(pw,rt); E=(3000,1000); la,lo=ll(2000,1000)
    for i in range(3):
        s.fix(0,0,0,90); s.fix(0,0,0,90); s.ev(f"(function(){{addStop();var t=stops[0];t.pt=L.latLng({la},{lo});t.input.value='Ann'}})()"); s.go(E); print('  trip',i+1,s.ev("({u:!!routeOpts[routeSel].usual,steps:steps.map(function(x){return x.type+' '+(x.name||'')})})")); s.drive(OWN+[(3000,1000)],50); s.tick(2); print('    ended',s.ev('!steps'),info(s)); s.ev("resultsEl.innerHTML='';toPt=null;toEl.value=''")
    print(s.log('usual roads'),s.errs); s.close()
def cams(pw):
    way=lambda i,n,g:{'type':'way','id':i,'tags':{'highway':'primary','name':n,'maxspeed':'60'},'geometry':[dict(lat=ll(*p)[0],lon=ll(*p)[1]) for p in g]}
    R=[(0,0),(1000,0),(1000,1000)]; S=[I('DEPART',(0,0),street='Main'),I('TURN_LEFT',(1000,0),street='Side'),I('ARRIVE',(1000,1000))]
    W=[way(1,'Main',[(-500,0),(3000,0)]),way(2,'Side',[(1000,0),(1000,1500)]),way(3,'Cross',[(600,-500),(600,500)]),way(4,'Parallel',[(-500,60),(3000,60)])]
    for nm,c,route in (('on my road',(600,6),1),('side of a crossing road',(600,22),1),('past my turn, straight on',(1250,3),1),('parallel road 60 m',(600,60),1),('after my turn',(1004,200),1),('no route, my road',(600,6),0),('no route, crossing road',(600,40),0),('no route, parallel road',(600,60),0)):
        s=Sim(pw,R,S); s.osm=W; s.fix(0,0,0,90); la,lo=ll(*c)
        if route: s.go((1000,1000)); s.tick(3)
        s.ev(f"cams=[{{id:1,lat:{la},lon:{lo},max:60}}];corrCams=[]"); s.fix(20,0,40,90); s.tick(2); s.pg.wait_for_timeout(100)
        s.ev(f"cams=[{{id:1,lat:{la},lon:{lo},max:60}}];corrCams=[]"); s.drive([(20,0),(1000,0)]+([(1000,500)] if route else [(1400,0)]),55)
        print('  %-28s'%nm,'called' if any('camera' in r['text'] for r in s.said()) else 'silent','| my road',s.ev('curWay&&curWay.name'),s.errs); s.close()
if __name__=='__main__':
    with sync_playwright() as pw:
        for f in [globals()[x] for x in sys.argv[2:] or ('learn','origins','once','refuse','refuse2','refuse3','stops','paused','cams')]: print('==',f.__name__,flush=True); f(pw)
