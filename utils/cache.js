'use strict';

// Cache utility: stores last 25 contacts in chrome.storage.local

const Cache = (() => {
  const KEY = 'recentContacts';
  const MAX = 25;

  function normalizeUrl(url) {
    if (!url || typeof url !== 'string') return '';
    try {
      const u = new URL(url);
      return (u.origin + u.pathname).replace(/\/+$/, '').toLowerCase();
    } catch (_) {
      return url.split('?')[0].replace(/\/+$/, '').toLowerCase();
    }
  }

  async function getContacts() {
    return new Promise((resolve) => {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
        return resolve([]);
      }
      chrome.storage.local.get([KEY], (result) => {
        resolve(result[KEY] || []);
      });
    });
  }

  async function addContact(contact) {
    const contacts = await getContacts();
    const normNew = normalizeUrl(contact.profileUrl);
    // Remove duplicate by normalized profileUrl or exact name if URL missing
    const filtered = contacts.filter(c => {
      if (!c) return false;
      if (normNew && normalizeUrl(c.profileUrl) === normNew) return false;
      if (!normNew && contact.name && c.name && contact.name.trim().toLowerCase() === c.name.trim().toLowerCase()) return false;
      return true;
    });
    const updated = [contact, ...filtered].slice(0, MAX);
    return new Promise((resolve) => {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
        return resolve();
      }
      chrome.storage.local.set({ [KEY]: updated }, resolve);
    });
  }

  async function clearContacts() {
    return new Promise((resolve) => {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
        return resolve();
      }
      chrome.storage.local.set({ [KEY]: [] }, resolve);
    });
  }

  return { getContacts, addContact, clearContacts };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = Cache;
}
