"""python3 links.py <ota folder> [case ...]: a road beside the route with weak GPS, the sign on a freeway-to-freeway link, a ramp's own lower number. v132"""
import sys; sys.path[:0]=[__import__('os').path.dirname(__import__('os').path.abspath(__file__))]
from ahead import *
def beside13(pw):   # 1 Jan 11:40: on the freeway at 64, GPS +-10 puts the car 13 m to the side, another road runs there: no new route. In town: as before
    for hw,off,acc,want in (('motorway',13,10,False),('motorway',14,10,False),('primary',13,10,True),('motorway',30,10,True),('motorway',15,4,True),('motorway',25,12,True)):
        s=Sim(pw,[(0,0),(3000,0)],[I('DEPART',(0,0),street='Main'),I('ARRIVE',(3000,0))]); side=off+6 if off<20 else off
        s.osm=[road(1,'Main',hw,[(-500,0),(5000,0)],maxspeed='80'),road(2,'Other','secondary',[(700,side),(2500,side)],maxspeed='60')]
        s.fix(0,0,0,90); s.go((3000,0)); s.tick(3); s.drive([(0,0),(690,0)],64,acc); n=s.reqs; s.drive([(700,off),(1500,off)],64,acc); r=s.reqs-n
        print('   %s, %d m to the side, GPS %d: new route %s (want %s)'%(hw,off,acc,r>0,want),s.errs); assert not s.errs and (OLD or (r>0)==want); s.close()
FW2=[road(1,'Freeway One','motorway',[(-500,0),(6000,0)])]
def connector(pw):  # 1 Jan 11:58 and 17:50: a link from one freeway to the next, TomTom says 120 there: the sign stays, no "?"
    P=[(0,0),(1000,0),(1200,-60),(1600,-260),(1900,-500),(2000,-900),(2000,-3000)]
    for lim in (120,None):
        s=TT(pw,P,[I('DEPART',(0,0),street='Freeway One'),I('KEEP_LEFT',(1000,0),street='Freeway Two'),I('ARRIVE',P[-1])]); s.lim=lambda x,y,l=lim:l
        s.osm=FW2+[road(2,None,'motorway_link',P[1:5]),road(3,'Freeway Two','motorway',P[4:]+[(2000,-5000)])]
        s.fix(0,0,0,90); s.go(P[-1]); s.tick(3); a=signs(s,P,80); print('  ',runs(a[8:]),said(s),s.log('ramp'),s.errs); assert not s.errs and (OLD or set(a[8:])=={120}); s.close()
def offon(pw):      # off the freeway, over a normal road and on again: that ramp still shows "?"
    P=[(0,0),(1000,0),(1200,-80),(1400,-200),(1800,-200),(2000,-80),(2200,0),(4000,0)]
    s=TT(pw,P,[I('DEPART',(0,0),street='Freeway One'),I('TAKE_EXIT',(1000,0),street='Cross',turnAngleInDecimalDegrees=20),I('ARRIVE',P[-1])])
    s.osm=FW2+[road(2,None,'motorway_link',P[1:4]),road(3,'Cross','primary',P[3:5],maxspeed='60'),road(4,None,'motorway_link',P[4:7])]
    s.fix(0,0,0,90); s.go(P[-1]); s.tick(3); a=signs(s,P[:4],60); print('  ',runs(a[8:]),s.errs); assert not s.errs and None in a and a[-1] is None; s.close()
def keeps(pw):      # 1 Jan 18:00: the ramp's own 60 shows, its next piece has no number: 60 stays, no "?"
    P=[(0,0),(1000,0),(1200,-80),(1300,-300),(1300,-600),(1300,-900),(1300,-2000)]
    s=TT(pw,P,[I('DEPART',(0,0),street='Freeway One'),I('TAKE_EXIT',(1000,0),street='Exit Road',turnAngleInDecimalDegrees=20),I('ARRIVE',P[-1])]); s.lim=lambda x,y:None
    s.osm=FW2+[road(2,None,'motorway_link',P[1:4],maxspeed='60'),road(3,None,'motorway_link',P[3:6]),road(4,'Exit Road','primary',P[5:],maxspeed='60')]
    s.fix(0,0,0,90); s.go(P[-1]); s.tick(3); signs(s,P[:2],80); a=signs(s,P[1:],50); i=a.index(60) if 60 in a else len(a); print('  ',runs(a),s.errs); assert not s.errs and 60 in a and (OLD or set(a[i:])=={60}); s.close()
class Late(TT):     # TomTom's answer arrives a fix or two after the question, as on a phone
    def serve(s,r):
        if 'reverseGeocode' in r.request.url and s.late: s.q.append([s.late,r]); return
        return TT.serve(s,r)
    def fix(s,*a,**k):
        for e in list(s.q):
            e[0]-=1
            if e[0]<0: s.q.remove(e); TT.serve(s,e[1]); s.pg.wait_for_timeout(60)
        TT.fix(s,*a,**k)
def late(pw):       # Odin: a late answer must not put "?" on the link before the keep rule is reached
    P=[(0,0),(1000,0),(1200,-60),(1600,-260),(1900,-500),(2000,-900),(2000,-3000)]
    class L(Late): pass
    for n in (1,2):
        L.late=n; L.q=[]
        s=L(pw,P,[I('DEPART',(0,0),street='Freeway One'),I('KEEP_LEFT',(1000,0),street='Freeway Two'),I('ARRIVE',P[-1])]); s.osm=FW2+[road(2,None,'motorway_link',P[1:3]),road(7,None,'motorway_link',P[2:4]),road(8,None,'motorway_link',P[3:5]),road(3,'Freeway Two','motorway',P[4:]+[(2000,-5000)])]
        s.fix(0,0,0,90); s.go(P[-1]); s.tick(3); a=signs(s,P,80); print('   late',n,runs(a[8:]),s.errs); assert not s.errs and (OLD or a[8:].count(None)<=2); s.close()
def diamond(pw):    # Odin: off the freeway, straight over a short cross road and on again: the ramp must still stop showing 120
    for gap in (0,15,30,60):   # 0: the two ramps meet at the cross road itself
        P=[(0,0),(1000,0),(1200,-60),(1600,-100)]+([(1600+gap,-100)] if gap else [])+[(2000+gap,-60),(2200+gap,0),(5000,0)]
        e=4 if gap else 3
        s=TT(pw,P,[I('DEPART',(0,0),street='Freeway One'),I('TAKE_EXIT',(1000,0),street='Through',turnAngleInDecimalDegrees=20),I('ARRIVE',P[-1])])
        s.osm=FW2+[road(2,None,'motorway_link',P[1:4]),road(9,'Cross Road','primary',[(1600,-500),(1600,-100),(1600,300)],maxspeed='60'),road(4,None,'motorway_link',P[e:e+3])]+([road(3,'Through Road','primary',P[3:5],maxspeed='60')] if gap else [])
        s.fix(0,0,0,90); s.go(P[-1]); s.tick(3); a=signs(s,P[:4],60); n=a[61:].count(120); print('   gap',gap,'| seconds of 120 after the gore',n,s.errs); assert not s.errs and (OLD or n<=8); s.close()
if __name__=='__main__':
    bad=0
    with sync_playwright() as pw:
        for f in [globals()[x] for x in sys.argv[2:] or ('beside13','connector','offon','keeps','late','diamond')]:
            print('==',f.__name__,flush=True)
            try: f(pw)
            except AssertionError as e: bad+=1; print('   FAILED',repr(e)[:200])
            except Exception as e: bad+=1; print('   ERROR',repr(e)[:300])
    print('END'); sys.exit(1 if bad else 0)
