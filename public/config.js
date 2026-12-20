// Connection settings for the work board's Supabase project.
// Find both values in Supabase: Project Settings > API.
// The anon key is meant to be public: the database's access rules
// (supabase/schema.sql) are what keep firm data private.
window.FC_CONFIG = {
  supabaseUrl: "https://YOUR-PROJECT-REF.supabase.co",
  supabaseAnonKey: "YOUR-ANON-KEY"
};
