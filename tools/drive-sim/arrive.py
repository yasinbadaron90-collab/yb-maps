"""python3 arrive.py <ota folder> [case ...]: the log is mailed at arrival and at every opening, and says why when it is not; the limit sign beside a side street. v122"""
import sys; sys.path[:0]=[__import__('os').path.dirname(__import__('os').path.abspath(__file__))]
from life import *
def L(s): return s.log('log mail')
def there(pw,**k):
    s=mk(pw,**k); s.fix(0,0,0,90); s.go((1000,400)); s.drive([(0,0),(1000,0),(1000,398)],50); assert not s.ev('!!steps'); return s
def quick(pw):      # stays on the screen
    s=there(pw); s.wait(6,1); P(s,'arrived +6 s (want 1)'); print('  ',L(s)); assert len(s.mails)==1 and 'You have arrived' in s.mails[0][1]['text']
    s.drive([(1000,400),(1000,560)],30); s.wait(1200,15); P(s,'rolled on 20 s to park, 20 min (want 1)'); assert len(s.mails)==1
    s.drive([(1000,560),(1000,2500)],50); s.wait(400,15); P(s,'next drive, no route (want 2)'); assert len(s.mails)==2 and s.mails[1][1]['from']>s.mails[0][1]['end']; print('  ',L(s)); s.close()
def leave(pw):      # the app is hidden 1 s after arriving
    s=there(pw); s.tick(1); hide(s,True); s.pg.wait_for_timeout(100); P(s,'hidden 1 s after arriving (want 1)'); assert len(s.mails)==1; hide(s,False); s.wait(300,15); assert len(s.mails)==1; s.close()
def closed(pw):     # closed 2 s after arriving, opened for 2.5 s an hour later
    s=there(pw); s.mode='down'; s.pg.evaluate("window.dispatchEvent(new Event('pagehide'))"); n=len(s.mails); s.mode='ok'; s.pg.reload(); s.tick(2.5); s.boot(); s.pg.wait_for_timeout(100); s.tick(.1)
    # __ybOta is put in by the test after loading, so the app's own first try at 1.5 s is called again here
    s.pg.evaluate("window.__ybOta=window.__ybOta||{};1"); s.ev('mailTick()'); s.pg.wait_for_timeout(100); P(s,f'opened for a moment (want {n+1})'); assert len(s.mails)==n+1; s.close()
def early(pw):      # the app itself tries at 1.5 s: __ybOta there from the start
    s=there(pw,code=False); s.ev(f"(localStorage.setItem('yb-maps-log-code','{CODE}'),0)"); s.pg.evaluate("window.dispatchEvent(new Event('pagehide'))"); s.pg.add_init_script("window.__ybOta={check:()=>Promise.resolve({}),ok:()=>Promise.resolve({}),apply:()=>Promise.resolve({}),reset:()=>Promise.resolve({})}")
    n=len(s.mails); s.pg.reload(); s.tick(3); s.pg.wait_for_timeout(200); P(s,f'open 3 s (want {n+1})'); assert len(s.mails)==n+1; s.close()
def again(pw):      # no answer, then closed: the same mail again, word for word
    s=there(pw); s.mode='down'; s.wait(8,1); print('  ',L(s)); assert any('failed: no signal' in x for x in L(s)); reopen(s); s.mode='ok'; s.ev('mailSoon()'); s.pg.wait_for_timeout(100); s.tick(1)
    print('  ',L(s)); assert any('sending again' in x for x in L(s)) and s.mails[-1][1]['text']==s.mails[0][1]['text']; s.wait(3600,30); assert len([m for m in s.mails if m[0]=='ok'])==1; s.close()
def why(pw):        # held back: every reason once
    s=mk(pw); s.fix(0,0,0,90); s.go((1000,400)); s.drive([(0,0),(700,0)],50); s.wait(60); s.pg.evaluate("document.getElementById('clear').click()"); s.wait(120); s.pg.evaluate("Object.defineProperty(navigator,'onLine',{value:false,configurable:true})"); s.wait(600,15)
    print('  ',L(s)); assert [any(w in x for x in L(s)) for w in ('a trip is on','less than 5 minutes','no signal')]==[True]*3 and len(L(s))==3 and not s.mails
    s.pg.evaluate("Object.defineProperty(navigator,'onLine',{value:true,configurable:true})"); s.wait(60); P(s,'signal back (want 1)'); assert len(s.mails)==1
    s.mode='bad'; s.drive([(700,0),(2000,0)],50); s.wait(900,15); print('  ',L(s)[-3:]); assert any('code is wrong' in x for x in L(s)); n=len(L(s)); s.wait(3600,30); assert len(L(s))==n; s.close()
    s=mk(pw); s.wait(900,30); assert not L(s) and not s.mails; print('   no drive: no lines'); s.close()
OLD='old' in sys.argv[1]
class Side(Sim):    # a road with 80, a side street without a number that leaves it at a small angle; TomTom says 60 for the side street
    def serve(s,r):
        if 'reverseGeocode' in r.request.url: return r.fulfill(json={'addresses':[{'address':{'speedLimit':'60.00KPH'}}]})
        return Sim.serve(s,r)
def sign(pw):
    way=lambda i,n,g,**k:{'type':'way','id':i,'tags':dict({'highway':'tertiary','name':n},**k),'geometry':[dict(lat=ll(*p)[0],lon=ll(*p)[1]) for p in g]}
    W=[way(1,'Main',[(-500,0),(3000,0)],maxspeed='80'),way(2,'Slip',[(300,10),(340,3),(400,60),(460,300)])]
    def run(path,nm):
        s=Side(pw,R,S); s.osm=W; s.fix(0,2,0,90); s.wait2=0; s.tick(4); s.drive(path,40); s.tick(5)
        out=[x for x in s.log('^limit \\d|^limit null|Speed limit') if 'candidate' not in x]; print('  ',nm,'|',[x[:70] for x in out],[r['text'] for r in s.said()],s.ev('currentLimit'),s.errs); s.close(); return out
    a=run([(0,2),(290,3),(300,7),(335,7),(350,3),(900,2)],'straight on past the side street')
    assert OLD or not any('60' in x for x in a); b=run([(0,2),(300,8),(340,4),(400,60),(460,300)],'really into the side street')
    print('   wrong 60 said:',any('60' in x for x in a),'| 60 shown on the side street:',any('60' in x for x in b))
def queue(pw):      # stop and go on a road without a number, 14 m beside a road with 80: the 60 must come through (Odin)
    way=lambda i,n,h,g,**k:{'type':'way','id':i,'tags':dict({'highway':h,'name':n},**k),'geometry':[dict(lat=ll(*p)[0],lon=ll(*p)[1]) for p in g]}
    s=Side(pw,R,S); s.osm=[way(1,'Main','tertiary',[(-500,0),(3000,0)],maxspeed='80'),way(2,'Service','service',[(300,0),(320,-14),(1500,-14)])]; s.fix(0,0,0,90); s.tick(4); s.drive([(0,0),(296,0)],50); x=320; o=[]
    for c in range(8):
        for k in range(4): x+=3; s.fix(x,-14,11,90)
        for k in range(4): s.fix(x,-14,0,90)
        o.append(s.ev('currentLimit'))
    print('   sign every 8 s:',o,s.errs); assert o[-1]==60 and o[2]==60; s.close()
def frozen(pw):     # arriving with the screen off: the page's timers stand still, only GPS fixes run code (Odin)
    s=mk(pw); s.pg.add_init_script("(function(){var si=window.setInterval,st=window.setTimeout;window.setInterval=function(f,t){return si(function(){if(!document.hidden)f()},t)};window.setTimeout=function(f,t){return t>=1000?st(function g(){if(document.hidden)return st(g,1000);f()},t):st(f,t)}})()")
    s.pg.reload(); s.tick(2); s.boot(); s.pg.evaluate("window.__ybOta=window.__ybOta||{};1"); s.fix(0,0,0,90); s.go((1000,400)); s.drive([(0,0),(900,0)],50); hide(s,True); s.drive([(900,0),(1000,0),(1000,398)],50)
    for i in range(8): s.fix(1000,398,0,0)
    s.pg.wait_for_timeout(100); P(s,'screen off, 8 fixes after arriving (want 1)'); assert len(s.mails)==1; s.close()
def resume(pw):     # closed in the middle of a trip and opened again, no GPS yet: nothing is mailed until the trip is done (Odin)
    s=mk(pw); s.fix(0,0,0,90); s.go((1000,400)); s.drive([(0,0),(700,0)],50); s.tick(6); s.pg.reload(); s.tick(2); s.boot(); s.pg.evaluate("window.__ybOta={};1"); s.wait(20,1); hide(s,True); hide(s,False); assert not s.mails
    s.drive([(700,0),(1000,0),(1000,398)],50); s.wait(8,1); P(s,'arrived (want 1)'); print('  ',L(s)); assert len(s.mails)==1; s.close()
class Slow(Side):   # TomTom answers two fixes later
    held=()
    def fix(s,*a,**k):
        Side.fix(s,*a,**k)
        for h in list(s.held):
            h[0]-=1
            if h[0]<0: s.held.remove(h); Side.serve(s,h[1]); s.pg.wait_for_timeout(15)
    def serve(s,r):
        if 'reverseGeocode' in r.request.url: s.held=list(s.held)+[[2,r]]; return
        return Side.serve(s,r)
def road(i,n,h,g,**k): return {'type':'way','id':i,'tags':dict({'highway':h},**dict(k,**({'name':n} if n else {}))),'geometry':[dict(lat=ll(*p)[0],lon=ll(*p)[1]) for p in g]}
def slip(pw):       # at a light on a road with 80, beside a slip lane without a number: the sign stays (Odin)
    s=Slow(pw,R,S); s.osm=[road(1,'Main','tertiary',[(-500,0),(3000,0)],maxspeed='80'),road(2,None,'primary_link',[(300,0),(320,-6),(380,-6),(400,-60)])]; s.fix(0,0,0,90); s.tick(4); s.drive([(0,-2),(300,-2)],50)
    for x in (310,320,328): s.fix(x,-4,25,90)
    o=[]
    for k in range(20): s.fix(330,-4,0,90); o.append(s.ev('currentLimit'))
    print('  ',sorted(set(map(str,o))),[r['text'] for r in s.said()],s.errs); assert set(o)=={80} and not s.said(); s.close()
def pieces(pw):     # a road with 80 goes on under the same name in short pieces without a number: TomTom's 60 must show as soon as before (Odin)
    s=Slow(pw,R,S); s.osm=[road(1,'Main','tertiary',[(-500,0),(300,0)],maxspeed='80')]+[road(10+i,'Main','tertiary',[(300+50*i,0),(350+50*i,0)]) for i in range(24)]; s.fix(0,0,0,90); s.tick(4); s.drive([(0,0),(296,0)],60); o=[]; x=300
    while x<1450: s.fix(x,0,60,90); o.append(s.ev('currentLimit')); x+=16.7
    print('   sign each second:',o,s.errs); assert 60 in o[:8]; s.close()
def unnamed(pw):    # off a road with 120 into unnamed road in 50 m pieces without a number: the 120 must go as soon as before (Odin)
    s=Slow(pw,R,S); s.osm=[road(1,'Main','trunk',[(-500,0),(3000,0)],maxspeed='120')]+[road(10+i,None,'unclassified',[(300,-50*i),(300,-50*i-50)]) for i in range(24)]; s.fix(0,0,0,90); s.tick(4); s.drive([(0,0),(296,0)],60); o=[]; y=-4
    while y>-1100: s.fix(300,y,60,180); o.append(s.ev('currentLimit')); y-=16.7
    print('   sign each second:',o[:30],s.errs); assert 120 not in o[4:]; s.close()
def named(pw):      # v123: 70 only between the two junctions, whatever the pieces say; another road there keeps its own number
    X=lambda lon:(lon-LON)*KX; Y=lambda lat:(lat-LAT)*KY; y=Y(-33.9567); a=X(18.5665); b=X(18.6320)
    def go(nm,x0,x1,name,tags,yy=y,hw='primary'):
        s=Side(pw,R,S); L=[x0-300+i*150 for i in range(int((x1-x0+600)/150)+1)]; s.osm=[road(i+1,name,hw,[(p,yy),(p+150,yy)],**({'maxspeed':tags[i%len(tags)]} if tags[i%len(tags)] else {})) for i,p in enumerate(L)]
        s.fix(x0,yy,0,90); s.tick(4); o=[]; x=x0
        while x<x1: s.fix(x,yy,60,90); o.append(s.ev('currentLimit')); x+=16.7
        print('  ',nm,o,[r['text'] for r in s.said()],s.errs); s.close(); return o
    n='Robert Sobukwe Road'; o=go('inside',a+1500,a+2300,n,['60','80','70',None]); assert set(o[3:])=={70}
    o=go('coming in from the west, tagged 60',a-300,a+300,n,['60']); assert o[10]==60 and o[-1]==70
    o=go('leaving to the east, tagged 80',b-300,b+300,n,['80']); assert o[10]==70 and o[-1]==80
    o=go('north of the box, tagged 60',a+4000,a+4300,n,['60'],Y(-33.92)); assert set(o[3:])=={60}
    o=go('another road inside, tagged 60',a+1500,a+1800,'Main',['60']); assert set(o[3:])=={60}
    M='Modderdam Road'; m=Y(-33.9250); c=X(18.6533)
    o=go('Modderdam, tagged 60 and 80',X(18.634),X(18.642),M,['60','80'],m,'tertiary'); assert set(o[3:])=={70}
    o=go('Modderdam, past Peter Barlow, tagged 80',c-300,c+300,M,['80'],m,'tertiary'); assert o[10]==70 and o[-1]==80
    o=go('Modderdam, the other one further north, tagged 60',X(18.634),X(18.637),M,['60'],Y(-33.9150),'residential'); assert set(o[3:])=={60}
    o=go('Settlers Way, tagged 100',a+1500,a+1800,'Settlers Way',['100']); assert set(o[3:])=={120}
def ramp(pw):       # v124: on a freeway with 120, a ramp tagged 60 lies nearer than the freeway line for 12 s: the sign stays; taking the ramp still works
    RR=[(0,0),(4000,0),(4300,-250),(4300,-900)]
    for take in (False,True):
        s=Slow(pw,RR,[I('DEPART',(0,0),street='Settlers Way'),I('TAKE_EXIT',(4000,0),street='Exit Road',turnAngleInDecimalDegrees=20),I('ARRIVE',(4300,-900))]); s.osm=[road(1,'Settlers Way','trunk',[(-500,0),(6000,0)]),road(2,None,'motorway_link',[(900,-30),(1000,-12),(1300,-12),(1400,-60)],maxspeed='60'),road(3,None,'motorway_link',[(4000,0),(4300,-250),(4300,-900)],maxspeed='60')]
        s.fix(0,0,0,90); s.go((4300,-900)); s.tick(3); s.drive([(0,-8),(3000,-8)] if not take else [(3000,-4),(4000,-2),(4300,-250),(4300,-600)],80); print('   takes the exit' if take else '   passes the ramp',s.ev('currentLimit'),[r['text'] for r in s.said() if 'limit' in r['text']],s.errs)
        assert s.ev('currentLimit')==(60 if take else 120) and (take or not [r for r in s.said() if 'limit 60' in r['text']]); s.close()
def lane(pw):       # v124: really on a long lane with 60, 12 m beside a freeway with 120, and the route gives no turn for it: 60 must come (Odin)
    s=Slow(pw,[(0,-12),(4000,-12)],[I('DEPART',(0,-12),street='Lane'),I('ARRIVE',(4000,-12))]); s.osm=[road(1,'Settlers Way','trunk',[(-900,0),(6000,0)]),road(2,None,'motorway_link',[(300,0),(340,-12),(5000,-12)],maxspeed='60')]
    s.fix(-300,0,80,90); s.tick(3); s.fix(-280,0,80,90); s.go((4000,-12)); o=[]; x=-260
    while x<1500: s.fix(x,0 if x<300 else -12,80,90); o.append((round(x),s.ev('currentLimit'))); x+=22.2
    at=[a for a,b in o if b==60][:1]; print('   60 shown at',at,'m (lane starts at 300)',o[0],o[-1],s.errs); assert at and at[0]<800 and o[-1][1]==60; s.close()
def ramps(pw):      # v124: four ramps with 60 one after the other beside a freeway with 120: never a word (Odin)
    s=Slow(pw,[(0,0),(6000,0)],[I('DEPART',(0,0),street='Settlers Way'),I('ARRIVE',(6000,0))]); s.osm=[road(1,'Settlers Way','trunk',[(-500,0),(7000,0)])]+[road(2+i,None,'motorway_link',[(900+1200*i,-30),(950+1200*i,-12),(1150+1200*i,-12),(1200+1200*i,-60)],maxspeed='60') for i in range(4)]
    s.fix(0,0,0,90); s.go((6000,0)); s.tick(3); s.drive([(0,-8),(5500,-8)],80); print('  ',s.ev('currentLimit'),[r['text'] for r in s.said() if 'limit' in r['text']],s.errs); assert s.ev('currentLimit')==120 and not [r for r in s.said() if 'limit 60' in r['text']]; s.close()
def switch(pw):     # v125: in Settings the switches themselves can be tapped, not only the words beside them
    s=mk(pw); s.ev(f"(localStorage.setItem('yb-maps-ways-off','1'),localStorage.setItem('yb-maps-log-code','{CODE}'),0)"); s.fix(0,0,0,90); s.ev('showSettings()'); s.tick(1); p=s.pg; W='#waystoggle + .sw'; o=[]
    p.screenshot(path='/tmp/v125_off.png') if p.locator(W).scroll_into_view_if_needed() is None else 0
    for tap in (W,W,'#waystoggle',W):
        p.locator(tap).click(); s.tick(1); o.append((s.ev('waysOn()'),'on' in p.locator(W).get_attribute('class').split(),p.locator(W).get_attribute('aria-label')))
    p.locator(W).click(); s.tick(1); p.screenshot(path='/tmp/v125_on.png'); print('  ',o,s.errs); assert [x[:2] for x in o]==[(True,True),(False,False),(True,True),(False,False)]
    for b,panel in (('#keytoggle','#keypanel'),('#mailtoggle','#mailpanel')):
        if p.locator(panel).count():
            h=lambda: 'hidden' in (p.locator(panel).get_attribute('class') or '').split(); a=h(); p.locator(b+' + .sw').click(); s.tick(1); c=h(); p.locator(b+' + .sw').click(); s.tick(1); print('  ',b,'opens and closes:',a,c,h()); assert a and not c and h()
        else: print('   no panel',panel)
    s.ev('showSettings()'); s.tick(1); s.ev('showSettings()'); s.tick(1); print('   after opening Settings again:',s.ev('waysOn()'),p.locator(W).get_attribute('class')); assert s.ev('waysOn()') and not s.errs; s.close()
if __name__=='__main__':
    with sync_playwright() as pw:
        for f in [globals()[x] for x in sys.argv[2:] or ('quick','leave','closed','early','again','why','sign','queue','frozen','resume','slip','pieces','unnamed','named','ramp','lane','ramps','switch')]:
            print('==',f.__name__,flush=True)
            try: f(pw)
            except AssertionError as e: print('   FAILED',repr(e)[:200],__import__('traceback').format_exc().splitlines()[-3][:120])
    print('END')
