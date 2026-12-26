-- Sungrown CRM (the Pipedrive replacement): organizations, people, orders, deals from the lead engine, activities, history, settings.
-- Also created on first request by crm/core.mjs.
CREATE TABLE IF NOT EXISTS crm_orgs(id TEXT PRIMARY KEY,name TEXT NOT NULL,kind TEXT NOT NULL,data TEXT NOT NULL,updated TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS crm_orders(order_no TEXT PRIMARY KEY,client TEXT NOT NULL,org_id TEXT,date TEXT NOT NULL,total REAL NOT NULL,status TEXT,market TEXT,rep TEXT);
CREATE INDEX IF NOT EXISTS crm_orders_date ON crm_orders(date);
CREATE INDEX IF NOT EXISTS crm_orders_org ON crm_orders(org_id,date);
CREATE TABLE IF NOT EXISTS crm_deals(id TEXT PRIMARY KEY,key TEXT,block TEXT,due TEXT,owner TEXT,stage TEXT NOT NULL,status TEXT NOT NULL,org_id TEXT,data TEXT NOT NULL,created TEXT NOT NULL,updated TEXT NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS crm_deals_key ON crm_deals(key);
CREATE INDEX IF NOT EXISTS crm_deals_block ON crm_deals(block,stage);
CREATE INDEX IF NOT EXISTS crm_deals_org ON crm_deals(org_id);
CREATE TABLE IF NOT EXISTS crm_activities(id TEXT PRIMARY KEY,deal_id TEXT,org_id TEXT,due TEXT,done INTEGER NOT NULL DEFAULT 0,owner TEXT,data TEXT NOT NULL,created TEXT NOT NULL,updated TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS crm_activities_deal ON crm_activities(deal_id);
CREATE INDEX IF NOT EXISTS crm_activities_owner ON crm_activities(owner,done,due);
CREATE TABLE IF NOT EXISTS crm_events(id TEXT PRIMARY KEY,deal_id TEXT NOT NULL,at TEXT NOT NULL,who TEXT NOT NULL,kind TEXT NOT NULL,text TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS crm_events_deal ON crm_events(deal_id,at);
CREATE TABLE IF NOT EXISTS crm_settings(key TEXT PRIMARY KEY,data TEXT NOT NULL,updated TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS crm_people(id TEXT PRIMARY KEY,key TEXT,name TEXT NOT NULL,org_id TEXT,data TEXT NOT NULL,created TEXT NOT NULL,updated TEXT NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS crm_people_key ON crm_people(key);
CREATE INDEX IF NOT EXISTS crm_people_org ON crm_people(org_id);
