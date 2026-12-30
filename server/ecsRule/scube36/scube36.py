"""ECS rule, 36 rooms, TRIAL of 28 Dec 2026. No libraries; replaceable inside the UI.
Run:  python3 scube36.py example_input.json
Input JSON: {"entries":[{"face":"Why","place":"pure"|neighbor word|"inverse","answered":1,"wrong_facts":0}],
             "settings":{...}}
Rooms per face: pure, four neighbors (face word leads), inverse = 36. A room is all or nothing.
Wobbles like a top for every gap and wrong fact; at the failure point it simply stops.
All numbers are uncalibrated defaults. See README.txt."""
import json, math, sys
VEC={'Where':(1,0,0),'When':(-1,0,0),'How':(0,1,0),'Why':(0,-1,0),'Who':(0,0,1),'What':(0,0,-1)}
OPP={'Who':'What','What':'Who','Where':'When','When':'Where','How':'Why','Why':'How'}
SETTINGS=dict(items_per_place=1, pure_distance=2.0, neighbor_share=0.67, degrees_per_unit=3.0,
              top_heavy_per_unit=0.05,
              resting_lean=15.0, most_extra_lean=15.0, nod_per_wrong_fact=2.0, nod_per_lean_degree=0.3,
              most_nod=10.0, push_to_flip_no_braces=60.0, push_to_flip_all_braces=90.0,
              powered=True, severity=3, brace_bonus=0.4,
              wobble_any=1.0, wobble_per_gap=0.25, wobble_per_wrong_fact=1.5)
PLACES=[(f,p) for f in VEC for p in ['pure','inverse']+[n for n in VEC if n not in (f,OPP[f])]]

def position(face,place,s):
    if place=='inverse': return (0,0,0)                      # centre: braces, never tilts
    if place=='pure': return tuple(s['pure_distance']*a for a in VEC[face])
    return tuple(a+s['neighbor_share']*b for a,b in zip(VEC[face],VEC[place]))

def report(x,y,wrong,entries,share,stopped):
    """Everything the team is told goes here; the drawing of the top carries no messages."""
    heavy=[n for n,v in (('Where',x),('When',-x),('How',y),('Why',-y)) if v>0.05]
    return dict(stopped=stopped, heavier_toward=heavy,
                wrong_facts=wrong,
                places_with_wrong_facts=['%s / %s'%(e['face'],e['place']) for e in entries if e.get('wrong_facts')],
                places_still_empty=['%s / %s'%k for k,v in share.items() if v<1])

def questions_for(face,place,s):
    """Under the hood: items_per_place is one number, or e.g. {"default":1,"Why":2,"Why/inverse":3}.
    A single place beats its face, which beats the default."""
    n=s['items_per_place']
    if isinstance(n,dict): n=n.get(face+'/'+place, n.get(face, n.get('default',1)))
    if int(n)!=n or n<1: raise ValueError('number of questions must be a whole number, 1 or more')
    placed=s.get('weight_placed',{}).get(face+'/'+place,0)   # "answer weight placed here": no question asked
    if int(placed)!=placed or not 0<=placed<=n: raise ValueError('%s/%s: cannot place more than its questions'%(face,place))
    return int(n-placed)

# level: (name, share of answers that may be wrong, off-balance units tolerated; one full face = 6)
LEVELS={1:('very forgiving',0.50,16.0),2:('forgiving',0.35,12.0),3:('moderate',0.25,8.0),
        4:('strict',0.15,6.5),5:('very strict',0.08,5.0)}

def apply_rule(entries, settings=None, spinning=True):
    s=dict(SETTINGS,**(settings or {}))
    share={k:(1.0 if questions_for(*k,s)==0 else 0.0) for k in PLACES}; done={k:0 for k in PLACES}; wrong=0
    for e in entries:
        k=(e['face'],e['place'])
        if k not in share: raise ValueError('no such place: %s %s'%k)
        for n in (e.get('answered',1),e.get('wrong_facts',0)):
            if int(n)!=n or n<0: raise ValueError('counts must be whole numbers, 0 or more')
        need=questions_for(*k,s)
        if need==0: wrong+=e.get('wrong_facts',0); continue
        done[k]=min(done[k]+e.get('answered',1),need); share[k]=1.0 if done[k]==need else 0.0   # all or nothing
        wrong+=e.get('wrong_facts',0)
    x=y=z=0.0
    for (f,p),w in share.items():
        q=position(f,p,s); x+=w*q[0]; y+=w*q[1]; z+=w*q[2]
    fill=sum(share.values())/len(PLACES)
    braces=sum(share[(f,'inverse')] for f in VEC)/6
    flip=s['push_to_flip_no_braces']+braces*(s['push_to_flip_all_braces']-s['push_to_flip_no_braces'])
    heavy=max(0.5,1+s['top_heavy_per_unit']*z)               # Who raises the weight, What lowers it
    raw=s['degrees_per_unit']*math.hypot(x,y)*heavy
    cap=s['most_extra_lean']
    extra=cap*math.tanh(raw/cap)                             # loading can never topple it
    nod=min(s['most_nod'], s['nod_per_wrong_fact']*wrong+s['nod_per_lean_degree']*extra)
    toward=[n for n,v in (('Where',x),('When',-x),('How',y),('Why',-y)) if v>0.05]
    # Spin is allowed once every face has at least one room filled by students; other gaps just wobble.
    faces_missing=[f for f in VEC if not any(done[k]>0 and share[k]==1 for k in PLACES if k[0]==f)]
    if s['powered']:
        # Powered variant: wobbles like a top, but at the failure point simply stops (no falling over).
        # Wobble shows EVERY gap and wrong fact, long before failure, even where gaps balance each other.
        # One strain meter, 0 to 100 percent: errors and lopsidedness, each as a share of what is tolerated.
        if s['severity'] not in LEVELS: raise ValueError('severity must be 1 to 5')
        name,err_ok,lop_ok=LEVELS[s['severity']]
        err_ok=s.get('wrong_share_tolerated') or err_ok; lop_ok=s.get('lopsided_tolerated') or lop_ok
        total=sum(questions_for(*k,s) for k in PLACES) or 1
        answered=sum(done.values())
        stretch=1+s['brace_bonus']*braces
        strain=(wrong/max(answered,total/3)/err_ok + math.hypot(x,y)/lop_ok)/stretch
        reached=strain>=1-1e-9
        gaps=sum(v<1 for v in share.values())
        wobble=(s['wobble_any']+s['wobble_per_gap']*gaps+s['wobble_per_wrong_fact']*wrong) if gaps or wrong else 0.0
        stopped=bool(reached and spinning)
        return dict(variant='powered', ready_to_generate=not faces_missing, faces_without_entry=faces_missing, loaded=round(fill,2), level=name, strain_percent=round(100*strain),
                    spin=0.0 if stopped else round(1+fill,2), lean_deg=round(s['resting_lean']+extra,1),
                    lean_toward=toward, wobble_deg=round(wobble,2), warning=strain>=0.8, stops=stopped,
                    state='Stopped' if stopped else 'Trued' if wobble==0 and not toward else 'Untrued',
                    report=report(x,y,wrong,entries,share,stopped),
                    still_empty=['%s / %s'%k for k,v in share.items() if v<1])
    return dict(loaded=round(fill,2), spin=round(1+fill,2), lean_deg=round(s['resting_lean']+extra,1),
                lean_toward=toward, nod_deg=round(nod,1), state='Trued' if nod<0.05 else 'Untrued',
                push_to_flip_deg=round(flip,1),
                still_empty=['%s / %s'%k for k,w in share.items() if w<1])

def hand_push(result, tilt_deg):
    """Only a person's push can turn the top over (Who and What swap). Short of the mark it springs back."""
    return 'flips' if tilt_deg>=result['push_to_flip_deg'] else 'springs back'

if __name__=='__main__':
    d=json.load(open(sys.argv[1]))
    print(json.dumps(apply_rule(d['entries'],d.get('settings'),d.get('spinning',True)),indent=2))
