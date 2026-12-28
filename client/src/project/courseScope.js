// Which course (assignment) the manager is editing in Under the Hood. '' is the default set every new course starts from.
// The choice is per tab (so two tabs editing different courses never save into each other), and a new tab starts on the
// course chosen last, instead of silently on the default set.
const KEY = 'ecs-editing-course';
const read = store => { try { return window[store].getItem(KEY); } catch { return null; } };
export const getCourse = () => { const tab = read('sessionStorage'); return tab !== null ? tab : (read('localStorage') || ''); };
export const setCourse = id => {
  for (const store of ['sessionStorage', 'localStorage']) { try { window[store].setItem(KEY, id || ''); } catch { /* storage unavailable */ } }
};
export const courseHeaders = (extra = {}) => { const id = getCourse(); return id ? { ...extra, 'X-ECS-Course': id } : extra; };
