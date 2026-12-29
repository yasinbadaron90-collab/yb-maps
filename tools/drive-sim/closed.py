"""python3 closed.py <ota folder> [case ...]: app 2.15, the phone mails the log when Maps is closed (MailJob.java played by a small stand-in). v126"""
import sys; sys.path[:0]=[__import__('os').path.dirname(__import__('os').path.abspath(__file__))]
from life import *
# the stand-in keeps its slot in localStorage under names the app does not use, so it survives a reload like the phone's own storage does
FAKE="""(function(){var g=function(){try{return JSON.parse(localStorage.getItem('T-job')||'{}')}catch(e){return {}}},p=function(o){localStorage.setItem('T-job',JSON.stringify(o))};
window.YBStore={get:function(){return ''},set:function(){},
mailKeep:function(b,e,w,d){var o=g();if(o.sentEnd&&e<=o.sentEnd)return false;o.body=b;o.end=e;o.when=w;o.due=Date.now()+d;o.d=d;o.keeps=(o.keeps||0)+1;p(o);return true},
mailDone:function(e){var o=g();if(e&&o.end>e)return;delete o.body;delete o.end;delete o.due;o.dones=(o.dones||0)+1;p(o)},
mailState:function(){var o=g();return JSON.stringify({sentEnd:o.sentEnd||'',sentWhen:o.sentWhen||'',sentAt:o.sentAt||0,busy:!!o.busy,waiting:!!o.body})}};})();"""
class J(M):
    pass
def mkj(pw):
    s=J(pw,R,S); s.mails=[]; s.pg.add_init_script(FAKE); s.pg.add_init_script("window.__ybOta={check:()=>Promise.resolve({}),ok:()=>Promise.resolve({}),apply:()=>Promise.resolve({}),reset:()=>Promise.resolve({})}")
    s.ev(f"(localStorage.setItem('yb-maps-log-code','{CODE}'),0)"); s.pg.reload(); s.tick(2); s.boot(); s.fix(0,0,0,90); return s
def job(s): return s.pg.evaluate("JSON.parse(localStorage.getItem('T-job')||'{}')")
def phone(s,sec):   # Maps is closed for `sec`; the phone's job runs when it is due, with signal
    s.pg.evaluate("window.dispatchEvent(new Event('pagehide'))"); o=job(s); s.pg.goto('about:blank'); s.pg.clock.run_for(int(sec*1000)); sent=None
    if o.get('body') and o['d']<=sec*1000: sent=json.loads(o['body']); s.phone=getattr(s,'phone',[])+[sent]
    s.pg.goto('http://sim.test/index.html')
    if sent: s.pg.evaluate("()=>{var o=JSON.parse(localStorage.getItem('T-job'));o.sentEnd=o.end;o.sentWhen=o.when;o.sentAt=Date.now()-60000;delete o.body;delete o.end;localStorage.setItem('T-job',JSON.stringify(o))}")
    s.pg.reload(); s.tick(2); s.boot(); s.pg.wait_for_timeout(100); s.tick(1); return sent
def L(s): return s.log('log mail')
def nooverlap(s,ms): return all(a['end']<b['from'] for a,b in zip(ms,ms[1:]))
def middle(pw):     # closed in the middle of a drive, opened again 20 min later
    s=mkj(pw); s.go((1000,400)); s.drive([(0,0),(900,0)],40); m=phone(s,1200); print('  ','phone mailed',m and m['when'],'| app mailed',len(s.mails),L(s)); assert m and 'drive started' in m['text'] and not s.mails and any('by the phone' in x for x in L(s)); s.wait(900,15); assert not s.mails
    s.drive([(900,0),(3000,0)],50); s.wait(400,10); P(s,'next drive (want 1)'); assert len(s.mails)==1 and nooverlap(s,[m,s.mails[0][1]]); s.close()
def arrived(pw):    # normal arrival: the app mails it, the phone has nothing left to do
    s=mkj(pw); s.go((1000,400)); s.drive([(0,0),(1000,0),(1000,398)],50); s.wait(8,1); o=job(s); P(s,'arrived (want 1)'); print('   left for the phone:',o.get('body') is not None,'copies made',o.get('keeps')); assert len(s.mails)==1 and not o.get('body'); m=phone(s,3600); assert not m; s.wait(300,15); assert len(s.mails)==1; s.close()
def nosignal(pw):   # arrives without signal, closes Maps: the phone mails exactly what the app tried
    s=mkj(pw); s.mode='down'; s.go((1000,400)); s.drive([(0,0),(1000,0),(1000,398)],50); s.wait(8,1); t=s.mails[0][1]['text']; m=phone(s,900); print('   same text',m['text']==t,L(s)[-1:]); s.mode='ok'; assert m['text']==t; n=len(s.mails); s.wait(900,15); assert len(s.mails)==n; s.close()
def reopen2(pw):    # closed on the way and opened within 2 min: the trip goes on, one mail at the end
    s=mkj(pw); s.go((1000,400)); s.drive([(0,0),(700,0)],50); s.tick(6); m=phone(s,60); assert not m; s.fix(700,0,40,90); s.tick(3); s.drive([(700,0),(1000,0),(1000,398)],50); s.wait(10,1); P(s,'arrived (want 1)'); assert len(s.mails)==1 and not job(s).get('body'); s.close()
def busy(pw):       # opened while the phone is mailing: the app waits
    s=mkj(pw); s.go((1000,400)); s.drive([(0,0),(900,0)],40); s.pg.evaluate("document.getElementById('clear').click()"); s.tick(3); s.pg.evaluate("()=>{var o=JSON.parse(localStorage.getItem('T-job'));o.busy=1;localStorage.setItem('T-job',JSON.stringify(o))}"); s.wait(400,10); a=len(s.mails); s.pg.evaluate("()=>{var o=JSON.parse(localStorage.getItem('T-job'));delete o.busy;localStorage.setItem('T-job',JSON.stringify(o))}"); s.wait(60,10); print('   while busy',a,'after',len(s.mails),L(s)); assert a==0 and len(s.mails)==1; s.close()
def off(pw):        # mail switched off, or a wrong code: nothing stays behind for the phone
    s=mkj(pw); s.go((1000,400)); s.drive([(0,0),(900,0)],40); s.pg.evaluate("document.getElementById('clear').click()"); s.tick(6); s.ev('mailKeep(true)'); assert job(s).get('body'); s.ev('showSettings()'); s.tick(1); s.pg.evaluate("document.getElementById('mailoff').click()"); s.tick(1); assert not job(s).get('body'); s.wait(900,15); assert not s.mails; s.close()
    s=mkj(pw); s.mode='bad'; s.go((1000,400)); s.drive([(0,0),(1000,0),(1000,398)],50); s.wait(10,1); assert not job(s).get('body') and any('code is wrong' in x for x in L(s)); s.close(); print('   nothing left behind')
def oldapp(pw):     # app 2.14: YBStore without the new calls
    s=mk(pw); s.pg.evaluate("window.YBStore={get:function(){return ''},set:function(){}}"); s.fix(0,0,0,90); s.go((1000,400)); s.drive([(0,0),(1000,0),(1000,398)],50); s.wait(8,1); P(s,'old app, arrived (want 1)'); assert len(s.mails)==1 and not s.errs; s.close()
if __name__=='__main__':
    with sync_playwright() as pw:
        for f in [globals()[x] for x in sys.argv[2:] or ('middle','arrived','nosignal','reopen2','busy','off','oldapp')]:
            print('==',f.__name__,flush=True)
            try: f(pw)
            except AssertionError as e: print('   FAILED',__import__('traceback').format_exc().splitlines()[-3][:160])
    print('END')
