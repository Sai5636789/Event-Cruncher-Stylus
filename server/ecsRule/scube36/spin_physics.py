"""TRIAL, 30 Dec 2026: real spinning-top motion on top of the unchanged 36-room rule (scube36.py).
The rule judges the rooms. This file moves the top with rigid-body equations (Newton's laws for rotation)
about the bottom point, with gravity. All constants below are trial choices, not calibrated. No libraries.
  the rule's spin       -> how fast it is set spinning
  the rule's lean       -> the angle it is set down at
  heavier side          -> centre of mass moved off the axle (real uneven weight)
  the rule's wobble     -> size of the bump given at the start, which makes it nod
  the rule's stop       -> a brake drains the spin, and gravity makes the top fall onto a side"""
import math
from scube36 import apply_rule, position, PLACES, SETTINGS
I1,I3,MGL=2.0,1.0,2.0        # tilt inertia, spin inertia, weight x height of centre of mass
BASE_SPIN=5.0                # radians per second for the rule's spin 1.0
BRAKE=2.0                    # how fast the brake drains the spin (share per second)
OFFSET_PER_UNIT=0.01         # centre of mass off the axle, per unit of side imbalance

def add(a,b,k=1.0): return [x+k*y for x,y in zip(a,b)]
def cross(a,b): return [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]]
# state: body axes e1,e2,e3 (in room coordinates) and angular velocity w in body coordinates
def deriv(s,c,brake=0.0):
    e1,e2,e3,w=s[0:3],s[3:6],s[6:9],s[9:12]
    om=[e1[i]*w[0]+e2[i]*w[1]+e3[i]*w[2] for i in range(3)]
    g_body=[-e1[2],-e2[2],-e3[2]]                       # downward, seen from the top
    torque=[MGL*t for t in cross(c,g_body)]
    L=[I1*w[0],I1*w[1],I3*w[2]]
    d=[t-u for t,u in zip(torque,cross(w,L))]
    return cross(om,e1)+cross(om,e2)+cross(om,e3)+[d[0]/I1,d[1]/I1,d[2]/I3-brake*w[2]]
def step(s,c,h,brake=0.0):
    a=deriv(s,c,brake); b=deriv(add(s,a,h/2),c,brake); d=deriv(add(s,b,h/2),c,brake); e=deriv(add(s,d,h),c,brake)
    s=[x+h/6*(p+2*q+2*r+t) for x,p,q,r,t in zip(s,a,b,d,e)]
    e1,e3=s[0:3],s[6:9]                                  # keep the axes square against rounding drift
    n=math.sqrt(sum(x*x for x in e3)); e3=[x/n for x in e3]
    k=sum(x*y for x,y in zip(e1,e3)); e1=add(e1,e3,-k); n=math.sqrt(sum(x*x for x in e1)); e1=[x/n for x in e1]
    return e1+cross(e3,e1)+e3+s[9:12]
def lean_of(s): return math.degrees(math.acos(max(-1,min(1,s[8]))))

def start(lean,spin,bump):
    """Set down at 'lean' degrees, spinning, already circling smoothly; 'bump' is an extra tilt speed."""
    th=math.radians(lean)
    W=(I3*spin-math.sqrt((I3*spin)**2-4*I1*MGL*math.cos(th)))/(2*I1*math.cos(th))   # steady circling speed
    e3=[math.sin(th),0,math.cos(th)]; e1=[math.cos(th),0,-math.sin(th)]; e2=[0,1,0]
    return e1+e2+e3+[-W*math.sin(th), bump, spin]

def swing(lean,spin,bump,seconds=8,h=0.005):
    s=start(lean,spin,bump); lo=hi=lean
    for _ in range(int(seconds/h)):
        s=step(s,[0,0,1],h); a=lean_of(s); lo,hi=min(lo,a),max(hi,a)
    return hi-lo

def bump_for(lean,spin,wobble):
    """The bump that makes an evenly loaded top nod through 'wobble' degrees."""
    if wobble<=0: return 0.0
    lo,hi=0.0,2.0
    for _ in range(14):
        m=(lo+hi)/2
        if swing(lean,spin,m,5,0.01)<wobble: lo=m
        else: hi=m
    return (lo+hi)/2

def shown_nod(w):
    """The rule's wobble as drawn: exact up to 21 degrees, then rising ever more slowly (under 25),
    so that a side point never reaches the floor (45 degrees)."""
    return w if w<=21 else 21+4*math.tanh((w-21)/20)

SIDES=[(1,0,1),(0,1,1),(-1,0,1),(0,-1,1)]            # side points, seen from the bottom point
def height(s,v): return s[2]*v[0]+s[5]*v[1]+s[8]*v[2]
FLOOR_STIFF,FLOOR_DAMP,GRIP=2000.0,90.0,0.5   # floor push-back, how dead the bounce is, friction
def land_deriv(s,c,brake):
    """The same top, now with the floor pushing back on any point that touches it."""
    d=deriv(s,c,brake); e1,e2,e3,w=s[0:3],s[3:6],s[6:9],s[9:12]
    om=[e1[i]*w[0]+e2[i]*w[1]+e3[i]*w[2] for i in range(3)]
    T=[0.0,0.0,0.0]
    for v in SIDES+[(0,0,2)]:
        r=[e1[i]*v[0]+e2[i]*v[1]+e3[i]*v[2] for i in range(3)]
        if r[2]>=0: continue
        u=cross(om,r); N=max(0.0,-FLOOR_STIFF*r[2]-FLOOR_DAMP*u[2])
        slide=math.sqrt(u[0]**2+u[1]**2+0.05**2)
        F=[-GRIP*N*u[0]/slide,-GRIP*N*u[1]/slide,N]
        T=add(T,cross(r,F))
    d[9]+=sum(x*y for x,y in zip(T,e1))/I1; d[10]+=sum(x*y for x,y in zip(T,e2))/I1; d[11]+=sum(x*y for x,y in zip(T,e3))/I3
    return d
def land_step(s,c,h,brake):
    a=land_deriv(s,c,brake); b=land_deriv(add(s,a,h/2),c,brake); d=land_deriv(add(s,b,h/2),c,brake); e=land_deriv(add(s,d,h),c,brake)
    s=[x+h/6*(p+2*q+2*r+t) for x,p,q,r,t in zip(s,a,b,d,e)]
    e1,e3=s[0:3],s[6:9]
    n=math.sqrt(sum(x*x for x in e3)); e3=[x/n for x in e3]
    k=sum(x*y for x,y in zip(e1,e3)); e1=add(e1,e3,-k); n=math.sqrt(sum(x*x for x in e1)); e1=[x/n for x in e1]
    return e1+cross(e3,e1)+e3+s[9:12]

# Instructor's switch: how strongly each gap or wrong fact shows. 3 = the rule as it was.
# It changes only the wobble, never when the top falls (that stays with "severity").
SENSITIVITY={1:0.5,2:0.75,3:1.0,4:1.5,5:2.0}
def judge(entries,settings=None):
    s=dict(SETTINGS,**(settings or {})); level=s.get('wobble_sensitivity',3)
    if level not in SENSITIVITY: raise ValueError('wobble_sensitivity must be 1 to 5')
    m=SENSITIVITY[level]
    s['wobble_per_gap']*=m; s['wobble_per_wrong_fact']*=m
    return apply_rule(entries,s)

def run(entries,settings=None,seconds=12,fps=30,sub=8,stop_at=6.0):
    r=judge(entries,settings); s_=dict(SETTINGS,**(settings or {}))
    empty=set(r['still_empty']); x=y=0.0
    for f,p in PLACES:
        if '%s / %s'%(f,p) not in empty:
            q=position(f,p,s_); x+=q[0]; y+=q[1]
    spin=BASE_SPIN*(r['spin'] or 1+r['loaded'])
    c=[OFFSET_PER_UNIT*x,OFFSET_PER_UNIT*y,1.0]
    s=start(r['lean_deg'],spin,bump_for(r['lean_deg'],spin,shown_nod(r['wobble_deg'])))
    frames=[]; f=0; braking=False
    while len(frames)<int(seconds*fps):
        frames.append(s); f+=1
        braking=braking or (r['stops'] and f/fps>stop_at)
        for _ in range(sub):
            if braking: s=land_step(s,c,1/fps/sub,BRAKE)
            else: s=step(s,c,1/fps/sub)
    return r,c,frames[:int(seconds*fps)]

def energy(s,c):
    w=s[9:12]; z=s[2]*c[0]+s[5]*c[1]+s[8]*c[2]
    return 0.5*(I1*w[0]**2+I1*w[1]**2+I3*w[2]**2)+MGL*z
