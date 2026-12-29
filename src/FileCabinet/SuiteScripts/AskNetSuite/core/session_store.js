/**
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 */
define(['N/record', 'N/search', 'N/log'], (record, search, log) => {
  const SESS_REC = 'customrecord_askns_session';
  const MSG_REC = 'customrecord_askns_message';

  function safeJsonParse(s, fb) { try { return JSON.parse(s || ''); } catch (_) { return fb; } }

  function mapSessionRow(r) {
    return {
      id: String(r.id),
      owner_user: String(r.getValue('custrecord_askns_ses_owner') || ''),
      title: String(r.getValue('custrecord_askns_ses_title') || '新对话'),
      group_name: String(r.getValue('custrecord_askns_ses_group') || ''),
      is_pinned: r.getValue('custrecord_askns_ses_pin') === true || r.getValue('custrecord_askns_ses_pin') === 'T',
      context: safeJsonParse(r.getValue('custrecord_askns_ses_ctx'), {}),
      last_message_at: String(r.getValue('custrecord_askns_ses_last') || '')
    };
  }

  function listSessions(currentUser, { search: kw } = {}) {
    const cols = ['custrecord_askns_ses_owner', 'custrecord_askns_ses_title', 'custrecord_askns_ses_group', 'custrecord_askns_ses_pin', 'custrecord_askns_ses_ctx', 'custrecord_askns_ses_last'];
    const rows = [];
    try {
      search.create({ type: SESS_REC, filters: [['custrecord_askns_ses_owner', 'is', String(currentUser.id)]], columns: cols }).run().each((r) => {
        const s = mapSessionRow(r);
        if (!kw || s.title.toLowerCase().includes(String(kw).toLowerCase())) {
          rows.push(s);
        }
        return rows.length < 200;
      });
    } catch (e) {
      log.debug('listSessions skipped', e.message);
    }
    rows.sort((a, b) => {
      if (a.is_pinned !== b.is_pinned) return a.is_pinned ? -1 : 1;
      return String(b.last_message_at).localeCompare(String(a.last_message_at));
    });
    return rows;
  }

  function assertSessionOwner(sessionId, currentUser) {
    const rec = record.load({ type: SESS_REC, id: sessionId });
    const owner = String(rec.getValue({ fieldId: 'custrecord_askns_ses_owner' }) || '');
    if (owner !== String(currentUser.id)) {
      throw Object.assign(new Error('Forbidden: session belongs to another user'), { code: 'FORBIDDEN' });
    }
    return rec;
  }

  function createSession(currentUser, { title, groupName, context } = {}) {
    const now = new Date().toISOString();
    const rec = record.create({ type: SESS_REC });
    const t = String(title || '新对话').slice(0, 80);
    rec.setValue({ fieldId: 'name', value: t });
    rec.setValue({ fieldId: 'custrecord_askns_ses_owner', value: String(currentUser.id) });
    rec.setValue({ fieldId: 'custrecord_askns_ses_title', value: t });
    rec.setValue({ fieldId: 'custrecord_askns_ses_group', value: String(groupName || '') });
    rec.setValue({ fieldId: 'custrecord_askns_ses_pin', value: false });
    rec.setValue({ fieldId: 'custrecord_askns_ses_ctx', value: JSON.stringify(context || {}) });
    rec.setValue({ fieldId: 'custrecord_askns_ses_last', value: now });
    const id = rec.save();
    return { id: String(id), owner_user: String(currentUser.id), title: t, group_name: String(groupName || ''), is_pinned: false, context: context || {}, last_message_at: now };
  }

  function getSession(sessionId, currentUser) {
    const rec = assertSessionOwner(sessionId, currentUser);
    const session = {
      id: String(rec.id),
      owner_user: String(rec.getValue({ fieldId: 'custrecord_askns_ses_owner' }) || ''),
      title: String(rec.getValue({ fieldId: 'custrecord_askns_ses_title' }) || ''),
      group_name: String(rec.getValue({ fieldId: 'custrecord_askns_ses_group' }) || ''),
      is_pinned: rec.getValue({ fieldId: 'custrecord_askns_ses_pin' }) === true || rec.getValue({ fieldId: 'custrecord_askns_ses_pin' }) === 'T',
      context: safeJsonParse(rec.getValue({ fieldId: 'custrecord_askns_ses_ctx' }), {}),
      last_message_at: String(rec.getValue({ fieldId: 'custrecord_askns_ses_last' }) || '')
    };
    const msgCols = ['custrecord_askns_msg_sess', 'custrecord_askns_msg_role', 'custrecord_askns_msg_content', 'custrecord_askns_msg_canvas', 'custrecord_askns_msg_cver', 'custrecord_askns_msg_exp', 'custrecord_askns_msg_cite', 'custrecord_askns_msg_trace', 'custrecord_askns_msg_opts', 'custrecord_askns_msg_pa', 'custrecord_askns_msg_sdf', 'custrecord_askns_msg_ts'];
    const messages = [];
    try {
      search.create({ type: MSG_REC, filters: [['custrecord_askns_msg_sess', 'is', String(sessionId)]], columns: msgCols }).run().each((r) => {
        messages.push({
          id: String(r.id),
          session_id: String(r.getValue('custrecord_askns_msg_sess')),
          role: String(r.getValue('custrecord_askns_msg_role') || 'USER'),
          content: String(r.getValue('custrecord_askns_msg_content') || ''),
          canvas: safeJsonParse(r.getValue('custrecord_askns_msg_canvas'), null),
          canvas_version: Number(r.getValue('custrecord_askns_msg_cver') || 0),
          explanation: safeJsonParse(r.getValue('custrecord_askns_msg_exp'), null),
          citations: safeJsonParse(r.getValue('custrecord_askns_msg_cite'), []),
          tool_trace: safeJsonParse(r.getValue('custrecord_askns_msg_trace'), []),
          suggestedOptions: safeJsonParse(r.getValue('custrecord_askns_msg_opts'), []),
          pendingAction: safeJsonParse(r.getValue('custrecord_askns_msg_pa'), null),
          sdfPack: safeJsonParse(r.getValue('custrecord_askns_msg_sdf'), null),
          timestamp: String(r.getValue('custrecord_askns_msg_ts') || '')
        });
        return messages.length < 200;
      });
    } catch (e) {
      log.debug('getSession messages skipped', e.message);
    }
    messages.sort((a, b) => Number(a.id) - Number(b.id));
    for (const m of messages) {
      if (m.pendingAction && m.pendingAction.id && typeof search.lookupFields === 'function') {
        try {
          const live = search.lookupFields({
            type: 'customrecord_askns_pending_act',
            id: m.pendingAction.id,
            columns: ['custrecord_askns_pa_status', 'custrecord_askns_pa_result']
          });
          if (live && live.custrecord_askns_pa_status) {
            m.pendingAction.status = String(live.custrecord_askns_pa_status);
          }
          if (live && live.custrecord_askns_pa_result) {
            const parsedRes = safeJsonParse(live.custrecord_askns_pa_result, null);
            if (parsedRes !== null) m.pendingAction.result = parsedRes;
          }
        } catch (e) {
          log.debug('pendingAction hydration skipped', { id: m.pendingAction.id, error: e.message });
        }
      }
    }
    return { session, messages };
  }

  function updateSession(sessionId, currentUser, patch = {}) {
    const rec = assertSessionOwner(sessionId, currentUser);
    if (patch.title !== undefined) {
      rec.setValue({ fieldId: 'name', value: String(patch.title).slice(0, 80) });
      rec.setValue({ fieldId: 'custrecord_askns_ses_title', value: String(patch.title).slice(0, 80) });
    }
    if (patch.group_name !== undefined) rec.setValue({ fieldId: 'custrecord_askns_ses_group', value: String(patch.group_name).slice(0, 40) });
    if (patch.is_pinned !== undefined) rec.setValue({ fieldId: 'custrecord_askns_ses_pin', value: Boolean(patch.is_pinned) });
    if (patch.context !== undefined) rec.setValue({ fieldId: 'custrecord_askns_ses_ctx', value: JSON.stringify(patch.context || {}) });
    rec.save();
    return getSession(sessionId, currentUser).session;
  }

  function deleteSession(sessionId, currentUser) {
    assertSessionOwner(sessionId, currentUser);
    record.delete({ type: SESS_REC, id: sessionId });
    return { deleted: true, id: String(sessionId) };
  }

  function appendMessage(sessionId, currentUser, msg) {
    const sRec = assertSessionOwner(sessionId, currentUser);
    const now = new Date().toISOString();
    const rec = record.create({ type: MSG_REC });
    rec.setValue({ fieldId: 'name', value: `msg_${sessionId}_${Date.now()}` });
    rec.setValue({ fieldId: 'custrecord_askns_msg_sess', value: String(sessionId) });
    rec.setValue({ fieldId: 'custrecord_askns_msg_role', value: String(msg.role || 'USER') });
    rec.setValue({ fieldId: 'custrecord_askns_msg_content', value: String(msg.content || '') });
    rec.setValue({ fieldId: 'custrecord_askns_msg_canvas', value: msg.canvas ? JSON.stringify(msg.canvas) : '' });
    rec.setValue({ fieldId: 'custrecord_askns_msg_cver', value: Number((msg.canvas && msg.canvas.version) || 0) });
    rec.setValue({ fieldId: 'custrecord_askns_msg_exp', value: msg.explanation ? JSON.stringify(msg.explanation) : '' });
    rec.setValue({ fieldId: 'custrecord_askns_msg_cite', value: JSON.stringify(msg.citations || []) });
    rec.setValue({ fieldId: 'custrecord_askns_msg_trace', value: JSON.stringify(msg.tool_trace || []) });
    rec.setValue({ fieldId: 'custrecord_askns_msg_opts', value: JSON.stringify(msg.suggestedOptions || []) });
    rec.setValue({ fieldId: 'custrecord_askns_msg_pa', value: msg.pendingAction ? JSON.stringify(msg.pendingAction) : '' });
    rec.setValue({ fieldId: 'custrecord_askns_msg_sdf', value: msg.sdfPack ? JSON.stringify(msg.sdfPack) : '' });
    rec.setValue({ fieldId: 'custrecord_askns_msg_ts', value: now });
    const id = rec.save();
    sRec.setValue({ fieldId: 'custrecord_askns_ses_last', value: now });
    sRec.save();
    return Object.assign({ id: String(id), session_id: String(sessionId), timestamp: now }, msg);
  }

  function getRecentHistory(sessionId, currentUser, { maxTurns = 12, maxChars = 6000 } = {}) {
    const { messages } = getSession(sessionId, currentUser);
    const slice = messages.slice(-maxTurns);
    let total = 0;
    const picked = [];
    for (let i = slice.length - 1; i >= 0; i--) {
      const m = slice[i];
      const text = String(m.content || '').slice(0, 1200);
      if (total + text.length > maxChars) break;
      total += text.length;
      picked.unshift({ role: m.role === 'ASSISTANT' ? 'CHATBOT' : 'USER', text });
    }
    return picked;
  }

  return { listSessions, createSession, getSession, updateSession, deleteSession, appendMessage, getRecentHistory };
});
