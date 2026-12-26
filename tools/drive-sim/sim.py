"""Drive simulator: python3 sim.py <ota dir>. Fake GPS + fake TomTom route, records what the app says and does."""
import sys,json,math,os,re,mimetypes
from playwright.sync_api import sync_playwright
OTA=sys.argv[1]; MAIN=os.path.abspath(os.path.join(os.path.dirname(__file__),'..','..'))
LAT,LON=-33.93,18.55; KY=110540; KX=111320*math.cos(math.radians(LAT))
ll=lambda x,y:(LAT+y/KY,LON+x/KX)
INIT="""
window.__said=[];(function(){var cur=null;
class U{constructor(t){this.text=t}}; window.SpeechSynthesisUtterance=U;
var s={speaking:false,pending:false,cancel(){if(cur){clearTimeout(cur.t);cur.r.cut=1;cur=null;s.speaking=false}},getVoices(){return[]},addEventListener(){},
speak(u){var r={t:Date.now(),text:u.text,cut:0};window.__said.push(r);s.speaking=true;cur={r:r,t:setTimeout(function(){cur=null;s.speaking=false;u.onend&&u.onend()},700+u.text.length*95)};u.onstart&&u.onstart()}};
Object.defineProperty(window,'speechSynthesis',{value:s});
Object.defineProperty(navigator,'geolocation',{value:{watchPosition(ok){window.__ok=ok;return 1},clearWatch(){},getCurrentPosition(){}}});
localStorage.setItem('yb-maps-tomtom-key','test');})();"""
class Sim:
    router=None
    def __init__(s,pw,route,steps,speedkmh=0):
        s.routeXY=route; s.steps=steps; s.reqs=0; s.next=None
        s.b=pw.chromium.launch(); s.pg=s.b.new_context(viewport={'width':390,'height':844},service_workers='block').new_page()
        s.errs=[]; s.pg.on('pageerror',lambda e:s.errs.append(str(e)))
        s.pg.clock.install(time='2027-01-05T09:00:00+02:00'); s.pg.add_init_script(INIT); s.pg.route('**/*',s.serve)
        s.pg.goto('http://sim.test/index.html'); s.tick(1.5); s.boot()
    def boot(s):
        for i in range(60):
            if s.pg.evaluate('!!window.__ev'): return
            s.tick(0.2)
        raise SystemExit('app did not start: '+str(s.errs))
    def serve(s,r):
        u=r.request.url
        if 'calculateRoute' in u:
            s.reqs+=1; return r.fulfill(json=s.router(u,r.request.post_data_json if r.request.method=='POST' else None) if s.router else s.tt())
        if u.startswith('http://sim.test/'):
            f=u.split('/',3)[3].split('?')[0]
            p=os.path.join(OTA,f)
            if not os.path.exists(p): p=os.path.join(MAIN,f)
            if not os.path.exists(p): return r.fulfill(status=404,body='')
            d=open(p,'rb').read()
            if f=='app.js':
                t=d.decode(); i=t.rindex('})();'); d=(t[:i]+'window.__ev=function(s){return eval(s)};\n'+t[i:]).encode()
            return r.fulfill(body=d,content_type=mimetypes.guess_type(f)[0] or 'text/plain')
        if 'interpreter' in u or 'overpass' in u: return r.fulfill(json={'elements':s.osm if hasattr(s,'osm') else []})
        return r.abort()
    def tt(s):
        pts=[dict(zip(('latitude','longitude'),ll(*p))) for p in s.routeXY]
        n=sum(math.dist(a,b) for a,b in zip(s.routeXY,s.routeXY[1:]))
        ins=[dict(i,point=dict(zip(('latitude','longitude'),ll(*i['xy'])))) for i in s.steps]
        return {'routes':[{'summary':{'lengthInMeters':int(n),'travelTimeInSeconds':int(n/20),'trafficDelayInSeconds':0},'legs':[{'points':pts}],'guidance':{'instructions':ins},'sections':[]}]}
    def ev(s,x): return s.pg.evaluate('s=>{var r=window.__ev(s);return r===undefined?null:JSON.parse(JSON.stringify(r))}',x)
    def tick(s,sec): s.pg.clock.run_for(int(sec*1000)); s.pg.wait_for_timeout(15)
    def fix(s,x,y,kmh,hdg,acc=5,rough=False):
        la,lo=ll(x,y); s.pg.evaluate('([a,o,v,h,c,r])=>window.__ok({coords:{latitude:a,longitude:o,speed:v,heading:h,accuracy:c},timestamp:Date.now(),rough:r})',[la,lo,kmh/3.6,hdg,acc,rough]); s.tick(1)
    def go(s,xy):
        la,lo=ll(*xy); s.ev(f"(function(){{toPt=L.latLng({la},{lo});toEl.value='Dest';fromPt=null;go();}})()"); s.pg.wait_for_timeout(200); s.tick(1); s.pg.wait_for_timeout(100)
        assert s.ev('!!steps'),'no route'
    def drive(s,path,kmh,acc=5,stop=None):
        v=kmh/3.6; pos=0; tot=sum(math.dist(a,b) for a,b in zip(path,path[1:]))
        while pos<=tot:
            q=pos
            for a,b in zip(path,path[1:]):
                L=math.dist(a,b)
                if q<=L: break
                q-=L
            t=q/L; h=math.degrees(math.atan2(b[0]-a[0],b[1]-a[1]))%360
            s.fix(a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t,kmh,h,acc); pos+=v
    def said(s): return s.pg.evaluate('window.__said')
    def log(s,pat): return [l[24:] for l in s.ev('ybLogList()') if re.search(pat,l)]
    def close(s): s.b.close()
