"""python3 cases.py <folder with the android-ota files>   (about 4 minutes)"""
from sim import *
I=lambda m,xy,**k:dict(maneuver=m,xy=xy,instructionType='TURN',**k)
def show(s):
    t0=s.said()[0]['t'] if s.said() else 0
    for r in s.said(): print(f"   {round((r['t']-t0)/1000):4}s {'CUT ' if r['cut'] else '    '}{r['text']}")
def freeway(pw):
    R=[(0,0),(3000,0),(3300,200),(3300,900)]
    S=[I('DEPART',(0,0),roadNumbers=['N1'],street='N1'),I('TAKE_EXIT',(3000,0),exitNumber='10',roadNumbers=['N1'],street='F W de Klerk Boulevard',turnAngleInDecimalDegrees=-20),I('KEEP_LEFT',(3300,200),roadNumbers=['N1'],street='Century City Drive'),I('ARRIVE',(3300,900))]
    for k in (120,100,60):
        s=Sim(pw,R,S); s.fix(0,0,0,90); s.go((3300,900)); s.drive(R,k); print(' speed',k); show(s); print('   errs',s.errs); s.close()
def curve(pw):   # road bends: straight line is much shorter than the drive
    R=[(0,0),(0,300),(250,300),(250,60),(600,60)]
    S=[I('DEPART',(0,0),street='A'),I('TURN_LEFT',(250,60),street='Massey Avenue'),I('ARRIVE',(600,60))]
    s=Sim(pw,R,S); s.fix(0,0,0,0); s.go((600,60)); s.drive(R,50); show(s); print('   errs',s.errs); s.close()
def garage(pw):
    R=[(0,0),(1000,0),(1000,120),(1150,120)]
    S=[I('DEPART',(0,0),street='A'),I('TURN_LEFT',(1000,0),street='B'),I('TURN_RIGHT',(1000,120),street='C'),I('ARRIVE',(1150,120))]
    s=Sim(pw,R,S); s.fix(0,0,0,90); s.go((1150,120)); s.drive([(0,0),(1000,0),(1000,60)],40); n=s.reqs
    for i in range(20): s.fix(1062,60+i%3,5,90,108)
    print('   reroutes on weak GPS:',s.reqs-n,s.log('reroute'))
    for i in range(50): s.fix(1070,60,0,90,20,True); s.tick(6)
    print('   route still on:',s.ev('!!steps'),s.log('trip ended')); show(s); print('   rough lines',len(s.log('rough')),'errs',s.errs); s.close()
def cam(pw):
    s=Sim(pw,[(0,0),(9,9)],[]); la,lo=ll(200,0); s.fix(0,0,0,90); s.ev(f"cams=[{{id:1,lat:{la},lon:{lo},max:60}}]")
    for i in range(5): s.fix(i*3,0,12,90,20)
    print('   walking/noise:',[r['text'] for r in s.said()])
    for i in range(5): s.fix(20+i*14,0,50,90,8)
    print('   driving:',[r['text'] for r in s.said()]); s.close()
def wrong(pw):    # real wrong turn must still reroute, good GPS
    R=[(0,0),(500,0),(500,800)]; S=[I('DEPART',(0,0),street='A'),I('TURN_LEFT',(500,0),street='B'),I('ARRIVE',(500,800))]
    for acc in (5,40,80):
        s=Sim(pw,R,S); s.fix(0,0,0,90); s.go((500,800)); s.drive([(0,0),(500,0)],50,5); n=s.reqs; s.drive([(500,0),(750,0)],50,acc); print('   acc',acc,'reroutes',s.reqs-n,[l[:110] for l in s.log('^reroute')][:2]); s.close()
if __name__=='__main__':
    with sync_playwright() as pw:
        for f in (freeway,curve,garage,cam,wrong): print('==',f.__name__); f(pw)
