"""python3 open.py <ota folder> [old]: a pickup still open at the destination no longer keeps the trip on; an early call no longer cuts a "now". v129"""
import sys; sys.path[:0]=[__import__('os').path.dirname(__import__('os').path.abspath(__file__))]
from cases import *
OLD='old' in sys.argv[2:]
def pickup(s,x,y):
    la,lo=ll(x,y); s.ev(f"(function(){{addStop();var t=stops[0];t.pt=L.latLng({la},{lo});t.input.value='Ann'}})()")
from urllib.parse import unquote
class Via(Sim):
    # the road to the pickup turns off and comes back, so driving straight on leaves the pickup open, as on the phone
    def serve(s,r):
        u=r.request.url
        if '/calculateRoute/' not in u: return Sim.serve(s,r)
        pts=[((lo-LON)*KX,(la-LAT)*KY) for la,lo in (map(float,x.split(',')) for x in unquote(u).split('/calculateRoute/')[1].split('/')[0].split(':'))]
        s.reqs+=1; a,b=pts[0],pts[-1]
        R=[a,(a[0],600),(1000,600),b] if len(pts)>2 else [a,b]   # up to the pickup and down to the destination from the north
        R=[p for i,p in enumerate(R) if not i or math.dist(p,R[i-1])>1]; s.routeXY=R
        s.steps=[I('DEPART',R[0],street='Main')]+[I('TURN_LEFT',p,street='Side') for p in R[1:-1]]+[I('ARRIVE',R[-1])]
        return r.fulfill(json=s.tt())
def trip(pw):
    R=[(0,0),(1000,0)]; S=[I('DEPART',(0,0),street='Main'),I('ARRIVE',(1000,0))]
    for name,end,secs,kmh,ends in (('parked at dest 6 min',995,360,0,True),('parked at dest 3 min',995,180,0,False),('parked 300 m short 6 min',700,360,0,False),('driving past dest',1000,0,40,False)):
        s=Via(pw,R,S); s.fix(0,0,0,90); pickup(s,400,600); s.go((1000,0)); s.drive([(0,0),(end,0)],40)
        if kmh: s.drive([(end,0),(1400,0)],kmh)
        for i in range(secs//5):
            s.fix(end,i%2,0,90); s.tick(4)
            if not s.ev('!!steps'): break
        on=s.ev('!!steps'); print('  ',name,'| trip on' if on else '| trip ended','| pickups open',s.ev('viaList().length') if on else '-',s.log('parked at the destination|arrived'),s.errs)
        assert not s.errs and (OLD or on!=ends); s.close()
def cut(pw):
    s=Sim(pw,[(0,0),(9,9)],[]); s.fix(0,0,0,90); s.ev("speak('Take exit 15 towards Somewhere Long Road now','now')"); s.tick(2); s.ev("speak(function(){return 'In 350 metres, turn left onto Next Road'},'turn')"); s.tick(12)
    r=[(x['text'][:30],x['cut']) for x in s.said()]; print('  ',r,s.errs); assert OLD or (r[0][1]==0 and len(r)==2 and r[1][1]==0); s.close()
    s=Sim(pw,[(0,0),(9,9)],[]); s.fix(0,0,0,90); s.ev("speak('In 350 metres, turn left onto Next Road','turn')"); s.tick(1); s.ev("speak(function(){return 'Turn left now'},'now')"); s.tick(8)
    r=[(x['text'][:30],x['cut']) for x in s.said()]; print('   now still cuts early:',r); assert r[0][1]==1 and r[1][1]==0; s.close()
def safe(pw):
    R=[(0,0),(1000,0)]; S=[I('DEPART',(0,0),street='Main'),I('ARRIVE',(1000,0))]
    def on(s,name):
        v=s.ev('!!steps'); print('  ',name,'| trip on' if v else '| trip ENDED',s.log('parked at the destination|trip ended|arrived|stop'),s.errs); assert OLD or (v and not s.errs and not s.log('parked at the destination')); s.close()
    # stop 20 m short of the destination, then stop-and-go under 7 km/h past it for 7 min
    s=Via(pw,R,S); s.fix(0,0,0,90); pickup(s,400,600); s.go((1000,0)); s.drive([(0,0),(980,0)],40); s.fix(980,0,0,90); x=980
    for i in range(84):
        x+=5; s.fix(x,0,5,90); s.tick(3); s.fix(x,0,0 if i%3==0 else 4,90)
        if not s.ev('!!steps'): break
    on(s,'stop and go past dest')
    s=Via(pw,R,S); s.fix(0,0,0,90); pickup(s,1000,145); s.go((1000,0)); s.drive([(0,0),(950,0)],40)
    for i in range(72): s.fix(950,i%2,0,90); s.tick(4)
    on(s,'pickup at dest, wait 6 min')
    s=Via(pw,[(0,0),(1000,0)],[]); s.fix(0,0,0,90); pickup(s,400,600); s.go((5,0)); s.drive([(0,0),(300,0),(45,0)],40)
    for i in range(72): s.fix(45,i%2,0,90); s.tick(4)
    on(s,'round trip, home before pickup')
if __name__=='__main__':
    with sync_playwright() as pw:
        for f in (trip,cut,safe): print('==',f.__name__); f(pw)
