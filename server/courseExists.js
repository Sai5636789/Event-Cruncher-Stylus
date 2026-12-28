// A manager save names a course by its id (X-ECS-Course). Only an existing, not removed course may receive settings, files or a map.
// No course (the default set) is always allowed. Returns false for a removed or unknown course.
async function courseExists(db, courseId) {
    if (!courseId) return true;
    try {
        const [rows] = await db.execute('SELECT 1 FROM ecs_assignments WHERE id = ? AND archived = 0', [courseId]);
        return rows.length > 0;
    } catch (error) { if (error.code === 'ER_NO_SUCH_TABLE') return false; throw error; }
}
const NO_COURSE = { error: 'That course no longer exists. Reload Under the Hood and choose a course again.' };
module.exports = { courseExists, NO_COURSE };
