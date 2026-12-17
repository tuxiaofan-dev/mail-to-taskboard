'use strict';
const path = require('node:path');
const defaults = require('../config.example.json');
const active = process.env.TASKBOARD_WEB ? JSON.parse(process.env.TASKBOARD_WEB) : null;
const site = active?.site || defaults.site;
const root = site.basePath;
const origin = site.origin;
const asset = path.join(__dirname, 'assets', 'mark.svg');
module.exports = { site, origin, root, asset, active };
