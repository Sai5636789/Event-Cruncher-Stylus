from scube36 import apply_rule, PLACES, VEC, SETTINGS, questions_for, LEVELS
def E(keys,wrong=0):
    L=[dict(face=f,place=p) for f,p in keys]
    if wrong: L[0]['wrong_facts']=wrong
    return L
face=lambda *F:[k for k in PLACES if k[0] in F]
assert len(PLACES)==36 and len(set(PLACES))==36
CASES=[('Empty',[],0),('All 36',PLACES,0),('Why face only',face('Why'),0),('Why and How',face('Why','How'),0),
 ('Why and Where',face('Why','Where'),0),('Who face only',face('Who'),0),('All 36, 2 wrong facts',PLACES,2),
 ('All but inverses, 7 wrong facts',[k for k in PLACES if k[1]!='inverse'],7),('All 36, 7 wrong facts',PLACES,7)]
for n,k,w in CASES:
    o=apply_rule(E(k,w) if k else [],dict(powered=False))
    assert o['lean_deg']+o['nod_deg']<o['push_to_flip_deg']
    print('%-32s lean %4.1f nod %4.1f flip needs %4.1f %s'%(n,o['lean_deg'],o['nod_deg'],o['push_to_flip_deg'],o['state']))
worst=apply_rule(E([k for k in PLACES if k[0] in ('Why','Where','Who')],1000),dict(powered=False))
assert worst['lean_deg']+worst['nod_deg']<=40 and worst['push_to_flip_deg']>=60
print('worst case stays up: lean',worst['lean_deg'],'nod',worst['nod_deg'])

print('--- powered variant: severity levels ---')
def falls(k,w,lv,items=1):
    L=[dict(face=f,place=p,answered=items) for f,p in k]
    if w: L[0]['wrong_facts']=w
    return apply_rule(L,dict(powered=True,severity=lv,items_per_place=items))['stops']
for lv in range(1,6):
    n1=next(w for w in range(999) if falls(PLACES,w,lv)); n3=next(w for w in range(999) if falls(PLACES,w,lv,3))
    print(lv,LEVELS[lv][0],'| complete team stops at',n1,'wrong of 36, or',n3,'of 108 | one face',falls(face('Why'),0,lv),'| two faces',falls(face('Why','Where'),0,lv))
    assert not falls(PLACES,0,lv)
P=dict(powered=True)
W=lambda keys,w=0:apply_rule(E(keys,w) if keys else [],P)
assert W(PLACES)['wobble_deg']==0 and W(PLACES)['state']=='Trued'
opp=W([k for k in PLACES if k not in (('Why','pure'),('How','pure'))])      # gaps that balance each other
assert opp['lean_toward']==[] and opp['wobble_deg']==1.5 and opp['state']=='Untrued'
assert W(PLACES,1)['wobble_deg']==2.5
assert W(PLACES,3)['wobble_deg']>W(PLACES,2)['wobble_deg']>W(PLACES,1)['wobble_deg']
assert W(PLACES[:10])['wobble_deg']>W(PLACES[:20])['wobble_deg']>0
s_=W(PLACES,13); assert s_['stops'] and s_['spin']==0 and s_['state']=='Stopped'
# settable number of questions
cfg=dict(items_per_place={'default':1,'Why':2,'Why/inverse':3}, powered=True)
assert questions_for('Why','pure',{**SETTINGS,**cfg})==2 and questions_for('Why','inverse',{**SETTINGS,**cfg})==3
full=[dict(face=f,place=p,answered=questions_for(f,p,{**SETTINGS,**cfg})) for f,p in PLACES]
assert apply_rule(full,cfg)['report']['places_still_empty']==[] and apply_rule(full,cfg)['strain_percent']==0
half=apply_rule([dict(face='Why',place='pure')],cfg); assert half['strain_percent']==0 and 'Why / pure' in half['report']['places_still_empty']  # all or nothing
one={**cfg,'weight_placed':{'Why/pure':1}}
assert apply_rule([dict(face='Why',place='pure')],one)['strain_percent']>0
full_room={**cfg,'weight_placed':{'Why/pure':2}}
r=apply_rule([],full_room); assert r['strain_percent']>0 and 'Why / pure' not in r['report']['places_still_empty']
try: questions_for('Why','pure',{**SETTINGS,**cfg,'weight_placed':{'Why/pure':3}}); raise SystemExit('should refuse')
except ValueError: pass
print('question-number checks passed')

one_each=[dict(face=f,place='pure') for f in VEC]
assert apply_rule(one_each)['ready_to_generate']
assert apply_rule(one_each[:-1])['faces_without_entry']==['What']
assert not apply_rule([],dict(weight_placed={f+'/pure':1 for f in VEC}))['ready_to_generate']   # placed weight is not a student entry
print('ready-to-spin checks passed')
