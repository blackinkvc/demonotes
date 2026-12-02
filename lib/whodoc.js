/**
 * 项目自带的「谁做的」档案：`<项目>/.demonotes/who.json`。
 *
 * 为什么要单独存一份在项目里，而不是只写在 ~/.demonotes/projects.json：
 *   1. **跟着项目走**。换机器、重装软件、把文件夹拷给别人，答案还在。
 *   2. **它是一份声明，不是一次查询结果**。会话日志会清、会长大，机器会换，
 *      但项目自己记得「我是谁做的」这件事应当始终成立。
 *
 * 定位是「上一次确认过的答案」，所以排序在本机会话账本之后也一样要看**新旧**：
 * 会话账本有新动静就以新的为准并顺手更新档案；会话账本查不到（典型场景就是
 * 换了台没干过活的机器）就直接用档案 —— 这是它最值钱的时候。
 *
 * 内容一律带证据：
 *   source —— session（查会话日志来的）/ marks（看痕迹文件来的）/ manual（人填的）
 *   sessions / files —— 依据是什么（会话 id 前 8 位、痕迹文件名）
 *   checkedAt / updatedAt —— 什么时候定的
 * 记这些是为了防止「认错过一次，然后跟着项目传一辈子」：看得见来源、看得见日期，
 * 界面上一个按钮就能推翻重认。
 *
 * 写不进去一律吞掉：只读目录、拔掉的移动硬盘、exFAT 盘的权限问题都不该
 * 影响主流程 —— 档案是增益，不是依赖。
 */

'use strict';
const fs = require('fs');
const path = require('path');

// 与 journal.js 的镜像目录同名：都放在项目里的隐藏目录下，避免主文件夹被弄乱。
const DIR = '.demonotes';
const FILE = 'who.json';
const VERSION = 1;

function docPath(projectPath) {
  return path.join(String(projectPath || ''), DIR, FILE);
}

/** 读档案。没有 / 坏了 / 版本不对都返回 null（当没有处理，不报错） */
function readWhoDoc(projectPath) {
  const p = docPath(projectPath);
  try {
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (!j || typeof j !== 'object') return null;
    return j;
  } catch (_) { return null; }
}

/**
 * 写档案。
 * data 里只收这些字段，多的不收 —— 免得把内存里的临时对象整个倒进项目目录。
 * 写失败返回 false，调用方不必管。
 */
function writeWhoDoc(projectPath, data) {
  const p = docPath(projectPath);
  try {
    const dir = path.dirname(p);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const body = {
      v: VERSION,
      agent: String(data.agent || '').slice(0, 60),
      model: String(data.model || '').slice(0, 60),
      modelList: Array.isArray(data.modelList) ? data.modelList.slice(0, 20) : [],
      agentManual: String(data.agentManual || '').slice(0, 60),
      modelManual: String(data.modelManual || '').slice(0, 60),
      evidence: {
        source: String((data.evidence && data.evidence.source) || '').slice(0, 20),
        sessions: Array.isArray(data.evidence && data.evidence.sessions) ? data.evidence.sessions.slice(0, 30) : [],
        files: Array.isArray(data.evidence && data.evidence.files) ? data.evidence.files.slice(0, 30) : [],
        mentions: Number((data.evidence && data.evidence.mentions) || 0),
        checkedAt: (data.evidence && data.evidence.checkedAt) || new Date().toISOString(),
      },
      updatedAt: new Date().toISOString(),
    };
    fs.writeFileSync(p, JSON.stringify(body, null, 2) + '\n');
    return true;
  } catch (_) { return false; }
}

module.exports = { readWhoDoc, writeWhoDoc, docPath, DIR, FILE, VERSION };
