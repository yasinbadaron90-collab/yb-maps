import sys; sys.path[:0]=[__import__('os').path.dirname(__import__('os').path.abspath(__file__))]
from cases import *
import json
CODE='a-long-test-code'
class M(Sim):
    mode='ok'; mails=None
    def serve(s,r):
        if '/maps-log' in r.request.url:
            if s.mails is None: s.mails=[]
            b=json.loads(r.request.post_data); s.mails.append((s.mode,b,r.request.headers.get('content-type'),bool(s.ev('!!steps')) if 0 else None))
            if s.mode=='down': return r.abort()
            if s.mode=='old': return r.fulfill(status=401,json={'error':{'message':'Not signed in'}},headers={'Access-Control-Allow-Origin':'*'})
            if s.mode=='bad': return r.fulfill(status=401,json={'maps':1,'ok':False},headers={'Access-Control-Allow-Origin':'*'})
            return r.fulfill(json={'maps':1,'ok':True},headers={'Access-Control-Allow-Origin':'*'})
        return Sim.serve(s,r)
    def wait(s,sec,step=5):
        for i in range(int(sec/step)): s.tick(step); s.pg.wait_for_timeout(5)
R=[(0,0),(1000,0),(1000,400)]; S=[I('DEPART',(0,0),street='A'),I('TURN_LEFT',(1000,0),street='B'),I('ARRIVE',(1000,400))]
def mk(pw,code=True):
    s=M(pw,R,S); s.mails=[]; s.pg.evaluate("window.__ybOta=window.__ybOta||{};1")
    if code: s.ev(f"(localStorage.setItem('yb-maps-log-code','{CODE}'),0)")
    return s
def P(s,t): print('  ',t,'| mails',len(s.mails),'|',s.ev('mailText()'),'|',s.errs)
def trip(pw):
    s=mk(pw); s.wait(120); P(s,'opened, no drive (want 0)'); s.fix(0,0,0,90); s.go((1000,400)); s.drive([(0,0),(990,0)],50); 
    for i in range(400): s.fix(990,0,0,90)
    P(s,'on the trip, standing 7 min (want 0)'); s.drive([(990,0),(1000,0),(1000,398)],50); n=len(s.mails); s.wait(30); P(s,f'arrived +30s, at arrival {n}'); s.wait(90); P(s,'arrived +2min (want 1)')
    m=s.mails[-1]; print(m[2],m[1]['when'],m[1]['code']==CODE); print(m[1]['text'][:900]); s.wait(3600,30); P(s,'1 h later (want 1)')
    s.drive([(1000,400),(1000,1400)],50); s.wait(200); P(s,'drove without a route, +3min (want 1)'); s.wait(200); P(s,'+6 min (want 2)'); print(s.mails[-1][1]['text']); assert s.mails[-1][1]['from']>s.mails[0][1]['end']; s.close()
def off(pw):
    s=mk(pw,False); s.fix(0,0,0,90); s.go((1000,400)); s.drive([(0,0),(1000,0),(1000,398)],50); s.wait(900,15); P(s,'no code (want 0)'); s.close()
def fail(pw):
    s=mk(pw); s.mode='down'; s.fix(0,0,0,90); s.go((1000,400)); s.drive([(0,0),(1000,0),(1000,398)],50); s.wait(3600,15); P(s,'no signal 1 h (few tries)')
    s.mode='ok'; k=len(s.mails); s.pg.evaluate("window.dispatchEvent(new Event('online'))"); s.wait(10); P(s,f'signal back (want {k+1})'); s.wait(3600,30); P(s,'no doubles'); s.close()
    for mode in ('old','bad'):
        s=mk(pw); s.mode=mode; s.fix(0,0,0,90); s.go((1000,400)); s.drive([(0,0),(1000,0),(1000,398)],50); s.wait(7200,30); P(s,mode+' 2 h'); s.close()

def ui(pw):
    s=mk(pw,False); s.fix(0,0,0,90); s.ev('showSettings()'); s.tick(1); p=s.pg
    def msg(): return p.evaluate("document.getElementById('mailmsg').textContent")
    p.locator('#mailtoggle').scroll_into_view_if_needed(); p.locator('#mailtoggle').click(); p.fill('#mailin','short'); p.click('#mailsave'); print('  ',msg())
    for mode in ('old','bad','down','ok'):
        s.mode=mode; p.fill('#mailin',CODE); p.click('#mailsave'); s.tick(1); p.wait_for_timeout(200); print('  ',mode,msg(),'| kept',s.ev("mailCode()")!='')
        if mode=='down': p.locator('#mailmsg').scroll_into_view_if_needed(); p.screenshot(path='/tmp/v120_open.png')
    p.locator('#mailmsg').scroll_into_view_if_needed(); p.screenshot(path='/tmp/v120_on.png'); print('  export has code:',CODE in s.ev('exportSettings()'),'log has code:',CODE in json.dumps(s.ev('ybLogList()')))
    s.ev('showSettings()'); s.ev('showSettings()'); s.tick(1); p.locator('#mailtoggle').click(); p.click('#mailoff'); print('  ',msg(),s.ev('mailCode()')=='',s.errs); s.close()
if __name__=='__main__':
    with sync_playwright() as pw:
        for f in [globals()[x] for x in sys.argv[2:] or ('trip','off','fail','ui')]: print('==',f.__name__,flush=True); f(pw)
