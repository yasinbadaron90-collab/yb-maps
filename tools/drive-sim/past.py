"""python3 past.py <ota folder> [case ...]: driving past the turns of a new route gets the next route sooner; parked just short of the destination ends the trip. v127"""
import sys; sys.path[:0]=[__import__('os').path.dirname(__import__('os').path.abspath(__file__))]
from cases import *
OLD='old' in sys.argv[1]
def block(s):       # every answer: next side street (each 150 m) to the right, then Back Road
    def r(u,b=None):
        x=s.at[0]; c=(int((x+12)//150)+1)*150; s.asked.append(round(x))
        R=[(x,0),(c,0),(c,-150),(3000,-150)]; s.routeXY=R; s.steps=[I('DEPART',(x,0),street='Main'),I('TURN_RIGHT',(c,0),street='Cross %d'%c),I('TURN_LEFT',(c,-150),street='Back Road'),I('ARRIVE',(3000,-150))]
        return s.tt()
    return r
def past(pw):       # straight on past every side street
    for k in (20,30,50):
        s=Sim(pw,[(0,0)],[]); s.at=(0,0); s.asked=[]; s.router=block(s); s.fix(0,0,0,90); s.go((3000,-150)); x=0; off=0; worst=0
        while x<900:
            s.at=(x,0); s.fix(x,0,k,90); off=s.ev('offSince?(Date.now()-offSince)/1000:0'); worst=max(worst,off); x+=k/3.6
        print('  ',k,'km/h | asked at m',s.asked,'| longest over 50 m off:',round(worst),'s',s.errs)
        assert not s.errs and (OLD or worst<=11); s.close()
def beside(pw):     # leaves the line by 38 m again and again (never 50): asked again for the same street only every 25 s, as v111
    s=Sim(pw,[(0,0)],[]); s.asked=[]
    def r(u,b=None):
        s.asked.append(s.ev('Date.now()')/1000); x=s.at[0]; s.routeXY=[(x-60,0),(3000,0),(3000,400)]; s.steps=[I('DEPART',(x-60,0),street='Main'),I('TURN_LEFT',(3000,0),street='Back Road'),I('ARRIVE',(3000,400))]; return s.tt()
    s.router=r; s.at=(0,0); s.fix(0,0,0,90); s.go((3000,400)); s.asked=[]
    p=[(0,0)]
    for k in range(12): x=100+k*130; p+=[(x,0),(x+20,-38),(x+40,-38),(x+60,0)]
    pos=0; tot=sum(math.dist(a,b) for a,b in zip(p,p[1:]))
    while pos<tot:
        q=pos
        for a,b in zip(p,p[1:]):
            L=math.dist(a,b)
            if q<=L: break
            q-=L
        s.at=(a[0]+(b[0]-a[0])*q/L,a[1]+(b[1]-a[1])*q/L); s.fix(*s.at,30,math.degrees(math.atan2(b[0]-a[0],b[1]-a[1]))%360); pos+=30/3.6
    g=[round(b-a) for a,b in zip(s.asked,s.asked[1:])]; print('   reroutes',len(s.asked),'gaps',g,s.errs); assert len(g)>=2 and all(x>=25 for x in g) and not s.errs; s.close()
PR=[(0,0),(1000,0),(1000,-120)]; PS=[I('DEPART',(0,0),street='A'),I('TURN_RIGHT',(1000,0),street='B'),I('ARRIVE',(1000,-120))]
def stand(s,x,y,n,acc=5):
    for i in range(n):
        s.fix(x,y,0,0,acc)
        if not s.ev('!!steps'): return i+1
    return None
def parked(pw):     # stands 40 m from the destination, off the line, the last turn cut short
    s=Sim(pw,PR,PS); s.fix(0,0,0,90); s.go((1000,-120)); s.drive([(0,0),(940,0)],40); s.drive([(940,0),(965,-40),(978,-87)],12); n=stand(s,978,-87,60); print('   ended after',n,'s',[r['text'] for r in s.said()][-2:],s.log('trip ended|standing at'),s.errs); assert OLD or (n and n<=13 and s.said()[-1]['text']=='You have arrived'); s.close()
    s=Sim(pw,PR,PS); s.fix(0,0,0,90); s.go((1000,-120)); s.drive([(0,0),(1000,0),(1000,-80)],30); s.fix(1000,-81,0,180); s.fix(1000,-81,0,180); s.tick(40); print('   no GPS after 2 fixes, ended:',not s.ev('!!steps')); assert OLD or not s.ev('!!steps'); s.close()
def notyet(pw):     # these must stay on
    def t(nm,R,S,to,path,at,acc=5,pre=None,n=40):
        s=Sim(pw,R,S); s.fix(*path[0],0,90); s.go(to); pre and pre(s); s.drive(path,40); k=stand(s,*at,n,acc); print('  ',nm,'| ended after',k,s.errs); assert k is None and not s.errs; s.close()
    t('90 m short, in a queue',PR,PS,(1000,-120),[(0,0),(1000,0),(1000,-30)],(1000,-30))
    t('last turn still ahead, 45 m away',[(0,0),(1000,0),(1000,-40)],[PS[0],PS[1],I('ARRIVE',(1000,-40))],(1000,-40),[(0,0),(978,0)],(973,0))
    for m in (20,12,5): t('robot %d m before the last corner, destination 35 m round it'%m,[(0,0),(1000,0),(1000,-35)],[PS[0],PS[1],I('ARRIVE',(1000,-35))],(1000,-35),[(0,0),(1000-m-5,0)],(1000-m,0),n=25)
    t('passing the back of the destination, 1 km to go',[(0,0),(500,0),(500,500),(1000,500),(1000,40),(500,40)],[PS[0],I('TURN_LEFT',(500,0),street='B'),I('ARRIVE',(500,40))],(460,40),[(0,0),(460,0)],(460,0))
    s=Sim(pw,PR,PS); s.fix(0,0,0,90); s.go((1000,-120)); s.drive([(0,0),(1000,0),(1000,-75)],30)
    for i in range(12): s.fix(1000,-75-i*.5,0 if i%6 else 9,180)      # creeping in a queue
    k=s.ev('!!steps'); print('   creeping, still on:',k); assert k; s.close()
def other(pw):      # parked at the end, then another destination while the phone sends no fixes: not arrived there (Odin)
    s=Sim(pw,PR,PS); s.fix(0,0,0,90); s.go((1000,-120)); s.drive([(0,0),(1000,0),(1000,-80)],30); s.fix(1000,-81,0,180); s.fix(1000,-81,0,180); la,lo=ll(6000,4000); s.ev(f"(function(){{toPt=L.latLng({la},{lo})}})()"); s.tick(40); a=s.log('arrived: standing'); print('   ',a,s.ev('!!steps')); assert not a and s.ev('!!steps'); s.close()
if __name__=='__main__':
    with sync_playwright() as pw:
        for f in [globals()[x] for x in sys.argv[2:] or ('past','beside','parked','notyet','other')]:
            print('==',f.__name__,flush=True)
            try: f(pw)
            except AssertionError as e: print('   FAILED',repr(e)[:200],__import__('traceback').format_exc().splitlines()[-3][:120])
    print('END')
