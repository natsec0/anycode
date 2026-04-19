'use strict';

class Store {
  constructor() { this.data = new Map(); }
  set(key, value) { this.data.set(key, value); }
  has(key) { return this.data.has(key); }
  get(key) {
    if (!this.data.has(key)) throw new Error(`shared key "${key}" is not set`);
    return this.data.get(key);
  }
  keys() { return [...this.data.keys()]; }
}

module.exports = { Store };
