const { createProxyMiddleware } = require('http-proxy-middleware');

module.exports = function (app) {
  // Determine backend URL (inside Docker network: http://server:4000, outside: http://localhost:4000)
  const target = process.env.REACT_APP_BACKEND_URL || (process.env.HOST === '0.0.0.0' ? 'http://server:4000' : 'http://localhost:4000');

  app.use('/api/admin/project-settings', (req, res, next) => {
    if (!['localhost:3000', '127.0.0.1:3000'].includes(req.get('Host'))) {
      return res.status(403).json({ error: 'Open the dashboard at http://localhost:3000/admin.' });
    }
    next();
  });

  app.use(
    '/api',
    createProxyMiddleware({
      target,
      changeOrigin: true,
    })
  );
};

