// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use clap::Parser;
use std::path::PathBuf;

#[derive(Parser, Debug)]
#[command(
    name = "lecture-transcriber",
    version,
    about = "Multi-tab Tauri v2 Lecture Transcriber, Synced Player & Section Summarizer"
)]
struct CliArgs {
    /// Custom Data Folder (defaults to ~/LectureTranscriber or LECTURE_TRANSCRIBER_DATA_DIR)
    #[arg(long)]
    data_dir: Option<PathBuf>,

    /// Run as headless loopback HTTP server on the given port without opening a GUI window
    #[arg(long)]
    headless_port: Option<u16>,
}

fn main() {
    let args = CliArgs::parse();

    if let Some(port) = args.headless_port {
        let rt = tokio::runtime::Runtime::new().expect("Failed to start Tokio runtime");
        rt.block_on(async move {
            lecture_transcriber_lib::run_headless_server(args.data_dir, port)
                .await
                .expect("Headless server failed");
        });
        return;
    }

    #[cfg(all(feature = "desktop", not(test)))]
    lecture_transcriber_lib::run_tauri_app(args.data_dir);

    #[cfg(not(all(feature = "desktop", not(test))))]
    {
        let rt = tokio::runtime::Runtime::new().expect("Failed to start Tokio runtime");
        rt.block_on(async move {
            lecture_transcriber_lib::run_headless_server(args.data_dir, 8788)
                .await
                .expect("Headless server failed");
        });
    }
}
