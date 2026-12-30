mod agy_config;
mod app_config;
mod codebuddy_config;
mod codex_config;
mod codex_rollout_file;
mod codex_state_db;
mod commands;
mod config;
mod copilot_config;
#[cfg(feature = "dev-bridge")]
mod dev_bridge;
mod dsh_config;
mod error;
mod gemini_config;
mod grok_config;
mod hermes_config;
mod host_open;
mod kimi_config;
mod kimi_session;
#[cfg(target_os = "linux")]
mod linux_fix;
mod mcode_config;
mod omp_config;
mod openclaw_config;
mod opencode_config;
mod pi_config;
mod qoder_config;
mod services;
mod session2md_settings;
mod session_manager;
mod settings;
mod stepcode_config;
mod sync_utils;
#[cfg(test)]
mod test_support;
mod workbuddy_config;
mod zcode_config;

pub fn run() {
    #[allow(unused_mut)]
    let mut context = tauri::generate_context!();

    // Browser mode: the renderer talks to the dev bridge over localhost, so the
    // app runs without any window at all. Release builds keep the config window.
    #[cfg(feature = "dev-bridge")]
    context.config_mut().app.windows.clear();

    tauri::Builder::default()
        .setup(|app| {
            #[cfg(feature = "dev-bridge")]
            dev_bridge::start(app.handle().clone());
            let _ = app;
            Ok(())
        })
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            commands::list_sessions,
            commands::sync_session_index,
            commands::cancel_session_content_search,
            commands::search_session_content,
            commands::clear_session_index,
            commands::get_session_messages,
            commands::stream_session_messages,
            commands::get_session_block_content,
            commands::get_session_image,
            commands::reveal_session_path,
            commands::delete_session,
            commands::delete_sessions,
            commands::export_session_markdown,
            commands::begin_session_export,
            commands::write_session_export,
            commands::finish_session_export,
            commands::open_external_url,
            commands::open_local_path,
            commands::read_local_image,
            commands::get_session2md_settings,
            commands::save_session2md_settings,
            commands::check_app_update,
            commands::show_main_window,
        ])
        .on_page_load(|webview, payload| {
            if webview.label() == "main"
                && payload.event() == tauri::webview::PageLoadEvent::Finished
            {
                let _ = webview.window().show();
            }
        })
        .run(context)
        .expect("error while running Session2md");
}
