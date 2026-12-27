"""python3 life.py <ota folder>: the log says how a trip stopped (X, Undo, app hidden, app closed) and the mail still goes out once. v121"""
import sys; sys.path[:0]=[__import__('os').path.dirname(__import__('os').path.abspath(__file__))]
from mail import *
PAT='app opened|app hidden|app in front|trip closed|trip put back|carried on'
def hide(s,h): s.pg.evaluate("h=>{Object.defineProperty(document,'hidden',{value:h,configurable:true});document.dispatchEvent(new Event('visibilitychange'))}",h); s.tick(1)
def reopen(s): s.pg.reload(); s.tick(1.5); s.boot(); s.tick(3); s.pg.evaluate("window.__ybOta=window.__ybOta||{};1")
def start(pw):
    s=mk(pw); hide(s,True); hide(s,False); s.fix(0,0,0,90); s.go((1000,400)); s.drive([(0,0),(900,0)],50); return s
def want(s,w):
    l=s.log(PAT); print('  ',l,s.errs); assert len(l)==len(w) and all(b in a for a,b in zip(l,w)) and not s.errs,w
def x(pw):
    s=start(pw); hide(s,True); hide(s,False); X="document.getElementById('clear').click()"; n=s.ev('stepIdx+" of "+(steps.length-1)')
    s.pg.evaluate(X); s.pg.evaluate("document.getElementById('undo-btn').click()"); s.tick(1); assert s.ev('!!steps'); s.pg.evaluate(X); s.tick(6); reopen(s)
    want(s,['app opened','app hidden','app in front','trip closed with the X, step '+n,'trip put back','trip closed','app opened']); assert 'never ended' not in s.log(PAT)[-1]
    s.wait(400); P(s,'X, then 6 min (want 1)'); assert len(s.mails)==1; s.close()
def kill(pw):
    s=start(pw); s.tick(6); reopen(s); want(s,['app opened','never ended','carried on']); s.close()
    s=start(pw); s.tick(6); s.pg.clock.run_for(1); s.ev("(function(){var t=readJson(TRIP_KEY);t.at-=900000;writeJson(TRIP_KEY,t)})()"); reopen(s); reopen(s)
    l=s.log(PAT); want(s,['app opened','never ended','app opened']); assert 'never' not in l[2] and not s.ev('!!toPt'); s.close()
if __name__=='__main__':
    with sync_playwright() as pw:
        for f in (x,kill): print('==',f.__name__,flush=True); f(pw)
    print('ALL OK')
