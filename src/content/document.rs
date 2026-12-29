//! Offline renderer. Each lease owns a single request/reply stream. Only a
//! complete, validated reply returns the child to the pool, so cancellation,
//! timeout and protocol failures cannot shift later replies by one document.

pub mod body;

use futures_util::{StreamExt, stream};
use serde::{Deserialize, Serialize, de::IgnoredAny};
use std::{
    collections::BTreeMap,
    env, fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    process::Stdio,
    sync::Mutex,
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout, Command},
    sync::Semaphore,
    time::timeout,
};

const VERSION: &str = "0.1.0";
const CONTRACT: u32 = 4;
const MIB: usize = 1024 * 1024;
const SOURCE_LIMIT: usize = 8 * MIB;
const REQUEST_LIMIT: usize = 16 * MIB;
const REPLY_LIMIT: usize = 64 * MIB;

#[derive(Serialize)]
pub struct Request<'a> {
    pub source: &'a str,
    pub lang: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub files: Option<&'a BTreeMap<String, String>>,
}

#[derive(Deserialize)]
struct Hello {
    version: String,
    contract: u32,
}

// Validate the envelope without allocating a second copy of HTML and blocks.
// Keep the wire bytes, including object key order, for the publisher.
#[derive(Deserialize)]
struct Page {
    #[serde(rename = "html")]
    _html: IgnoredAny,
    blocks: BlockList,
    #[serde(rename = "problems")]
    _problems: IgnoredAny,
}

#[derive(Deserialize)]
struct BlockList {
    contract: u32,
    #[serde(rename = "blocks")]
    _blocks: IgnoredAny,
}

struct Worker {
    child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
}

#[cfg(not(test))]
fn sibling(name: &str) -> io::Result<PathBuf> {
    Ok(env::current_exe()?.with_file_name(name))
}

// Cargo's `build-dir` may put a test binary far from the target directory, where
// `just build-worker` leaves the worker.
#[cfg(test)]
#[allow(clippy::unnecessary_wraps)]
fn sibling(name: &str) -> io::Result<PathBuf> {
    let target = env::var_os("CARGO_TARGET_DIR").map_or_else(|| "target".into(), PathBuf::from);
    Ok(Path::new(env!("CARGO_MANIFEST_DIR"))
        .join(target)
        .join("release")
        .join(name))
}

pub fn assets_path() -> Result<PathBuf, String> {
    if let Some(worker) = option_env!("LIVEVIEW_WORKER") {
        return Ok(Path::new(worker).with_file_name("assets.json"));
    }
    sibling("liveview-renderer.json").map_err(|e| e.to_string())
}

fn command() -> io::Result<Command> {
    if let (Some(bun), Some(bundle)) = (option_env!("LIVEVIEW_BUN"), option_env!("LIVEVIEW_WORKER"))
    {
        let mut command = guarded(bun.as_ref())?;
        command.args(["--no-env-file", "--no-install", bundle]);
        Ok(command)
    } else {
        guarded(&sibling("liveview-renderer")?)
    }
}

// A pipe EOF suffices for an idle child. Linux also kills a child stuck
// inside synchronous JS if the parent exits without running destructors.
#[cfg(target_os = "linux")]
fn guarded(program: &Path) -> io::Result<Command> {
    let launcher = option_env!("LIVEVIEW_SETPRIV")
        .map(PathBuf::from)
        .or_else(|| {
            env::split_paths(&env::var_os("PATH")?)
                .map(|dir| dir.join("setpriv"))
                .find(|path| path.is_file())
        })
        .ok_or_else(|| io::Error::other("renderer requires setpriv (util-linux)"))?;
    let mut cmd = Command::new(launcher);
    cmd.args(["--pdeathsig", "KILL", "--"]).arg(program);
    Ok(cmd)
}

#[cfg(not(target_os = "linux"))]
fn guarded(program: &Path) -> io::Result<Command> {
    Ok(Command::new(program))
}

impl Worker {
    fn start(mut command: Command) -> io::Result<Self> {
        let mut child = command
            .env_clear()
            .current_dir("/")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()?;
        Ok(Self {
            input: child.stdin.take().expect("piped stdin"),
            output: BufReader::with_capacity(65536, child.stdout.take().expect("piped stdout")),
            child,
        })
    }

    async fn line(&mut self, limit: usize) -> io::Result<Vec<u8>> {
        let mut bytes = Vec::new();
        (&mut self.output)
            .take(limit as u64 + 1)
            .read_until(b'\n', &mut bytes)
            .await?;
        if bytes.len() > limit {
            return Err(io::Error::other("renderer reply exceeds size limit"));
        }
        if bytes.pop() != Some(b'\n') {
            return Err(io::Error::other(
                "renderer exited before completing its reply",
            ));
        }
        Ok(bytes)
    }

    async fn handshake(&mut self) -> io::Result<()> {
        let hello: Hello = serde_json::from_slice(&self.line(4096).await?)
            .map_err(|e| io::Error::other(format!("invalid renderer handshake: {e}")))?;
        if hello.version != VERSION || hello.contract != CONTRACT {
            return Err(io::Error::other(format!(
                "renderer mismatch: expected {VERSION} contract {CONTRACT}, got {} contract {}",
                hello.version, hello.contract
            )));
        }
        Ok(())
    }

    async fn exchange(&mut self, bytes: &[u8]) -> io::Result<Vec<u8>> {
        self.input.write_all(bytes).await?;
        let line = self.line(REPLY_LIMIT).await?;
        let Page {
            blocks: BlockList { contract, .. },
            ..
        } = serde_json::from_slice(&line).map_err(|e| {
            #[derive(Deserialize)]
            struct Failure {
                error: String,
            }
            match serde_json::from_slice::<Failure>(&line) {
                Ok(failure) => io::Error::other(failure.error),
                Err(_) => io::Error::other(format!("invalid renderer JSON: {e}")),
            }
        })?;
        if contract != CONTRACT {
            return Err(io::Error::other("renderer changed contract during request"));
        }
        Ok(line)
    }
}

pub struct Pool {
    permits: Semaphore,
    idle: Mutex<Vec<Worker>>,
    deadline: Duration,
    launch: fn() -> io::Result<Command>,
}

impl Pool {
    pub fn new(jobs: usize) -> Self {
        let cores = std::thread::available_parallelism().map_or(1, usize::from);
        // A long-lived worker can retain over 500 MiB after loading the
        // diagram engine, math and every grammar. Leave room for replies.
        let memory = available_memory() / (768 * MIB);
        Self {
            permits: Semaphore::new(jobs.min(cores).min(memory).clamp(1, 8)),
            idle: Mutex::default(),
            deadline: Duration::from_secs(15),
            launch: command,
        }
    }

    pub async fn render(&self, name: &Path, request: Request<'_>) -> Result<Vec<u8>, String> {
        self.execute(request)
            .await
            .map_err(|e| format!("{}: renderer: {e}", name.display()))
    }

    async fn execute(&self, request: Request<'_>) -> io::Result<Vec<u8>> {
        let _permit = self.permits.acquire().await.expect("pool is open");
        if request.source.len() > SOURCE_LIMIT {
            return Err(io::Error::other("source exceeds 8 MiB"));
        }
        // Reject an oversized resource index before copying it into JSON.
        if let Some(files) = request.files {
            let mut size = request.source.len();
            for (path, hash) in files {
                size += path.len() + hash.len() + 6;
                if size >= REQUEST_LIMIT {
                    return Err(io::Error::other("request exceeds 16 MiB"));
                }
            }
        }
        let mut bytes = serde_json::to_vec(&request)?;
        bytes.push(b'\n');
        if bytes.len() > REQUEST_LIMIT {
            return Err(io::Error::other("request exceeds 16 MiB"));
        }
        let mut idle = self.idle.lock().expect("pool lock").pop();
        if let Some(worker) = &mut idle
            && worker.child.try_wait()?.is_some()
        {
            idle = None;
        }
        let (mut worker, fresh) = match idle {
            Some(worker) => (worker, false),
            None => (Worker::start((self.launch)()?)?, true),
        };
        let result = timeout(self.deadline, async {
            if fresh {
                worker.handshake().await?;
            }
            worker.exchange(&bytes).await
        })
        .await
        .unwrap_or_else(|_| Err(io::Error::other("worker timed out")));
        if result.is_ok() {
            self.idle.lock().expect("pool lock").push(worker);
        } else {
            let _ = worker.child.kill().await;
        }
        result
    }

    pub async fn shutdown(self) {
        for mut worker in self.idle.into_inner().expect("pool lock") {
            let _ = worker.child.kill().await;
        }
    }
}

fn available_memory() -> usize {
    let mut available = fs::read_to_string("/proc/meminfo")
        .ok()
        .and_then(|info| {
            info.lines().find_map(|s| {
                s.strip_prefix("MemAvailable:")?
                    .split_whitespace()
                    .next()?
                    .parse::<usize>()
                    .ok()
            })
        })
        .map_or(768 * MIB, |kb| kb * 1024);
    // Include ancestor limits, since a service can share a capped slice.
    let root = Path::new("/sys/fs/cgroup");
    let group = fs::read_to_string("/proc/self/cgroup").unwrap_or_default();
    let relative = group
        .lines()
        .find_map(|s| s.strip_prefix("0::/"))
        .unwrap_or("");
    for dir in root
        .join(relative)
        .ancestors()
        .take_while(|d| d.starts_with(root))
    {
        let read = |file| {
            fs::read_to_string(dir.join(file))
                .ok()?
                .trim()
                .parse::<usize>()
                .ok()
        };
        if let (Some(max), Some(used)) = (read("memory.max"), read("memory.current")) {
            available = available.min(max.saturating_sub(used));
        }
    }
    available
}

pub async fn run(files: Vec<PathBuf>, lang: Option<String>, jobs: usize, body_v2: bool) -> bool {
    let resources = if body_v2 {
        match body::runtime() {
            Ok((runtime, _)) => Some(runtime),
            Err(e) => {
                eprintln!("{e}");
                return false;
            }
        }
    } else {
        None
    };
    let pool = Pool::new(jobs);
    let mut success = true;
    {
        // Look ahead past slow diagrams while keeping stdout in input order.
        let mut results = stream::iter(files)
            .map(|file| async {
                let mut source = String::new();
                fs::File::open(&file)
                    .and_then(|f| f.take(SOURCE_LIMIT as u64 + 1).read_to_string(&mut source))
                    .map_err(|e| format!("{}: {e}", file.display()))?;
                let lang = lang.as_deref().unwrap_or_else(|| {
                    if file.parent().is_some_and(|p| p.ends_with("zh")) {
                        "zh"
                    } else {
                        "en"
                    }
                });
                let request = Request {
                    source: &source,
                    lang,
                    files: None,
                };
                let mut page = pool.render(&file, request).await?;
                if let Some(runtime) = &resources {
                    page = body::inspect(&pool, &file, &source, lang, page, runtime)
                        .await
                        .map_err(|e| format!("{}:{e}", file.display()))?;
                }
                if !body_v2 {
                    page.push(b'\n');
                }
                Ok::<_, String>((file, page))
            })
            .buffered(pool.permits.available_permits() * 12);
        let mut out = io::BufWriter::new(io::stdout().lock());
        while let Some(result) = results.next().await {
            match result {
                Ok((file, bytes)) => {
                    if let Err(e) = out.write_all(&bytes).and_then(|()| out.flush()) {
                        eprintln!("{}: {e}", file.display());
                        success = false;
                        break;
                    }
                }
                Err(error) => {
                    eprintln!("{error}");
                    success = false;
                }
            }
        }
    }
    pool.shutdown().await;
    success
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    fn script(body: &str) -> io::Result<Command> {
        let shell = env::split_paths(&env::var_os("PATH").unwrap())
            .map(|dir| dir.join("sh"))
            .find(|file| file.is_file())
            .unwrap();
        let mut cmd = guarded(&shell)?;
        cmd.arg("-c").arg(body);
        Ok(cmd)
    }

    fn fixture() -> io::Result<Command> {
        script(
            r#"
            echo '{"version":"0.1.0","contract":4}'
            while read -r line; do
                case "$line" in
                    *crash*) exit 2 ;;
                    *hang*) read -r next ;;
                    *broken*) echo '{' ;;
                    *) echo '{"html":"ok","blocks":{"contract":4,"blocks":[]},"problems":[]}' ;;
                esac
            done
        "#,
        )
    }

    async fn send(pool: &Pool, source: &str) -> Result<Vec<u8>, String> {
        pool.render(
            Path::new("example.md"),
            Request {
                source,
                lang: "en",
                files: None,
            },
        )
        .await
    }

    #[tokio::test]
    async fn a_failed_document_does_not_lose_the_next_one() {
        let mut pool = Pool::new(1);
        pool.deadline = Duration::from_millis(500);
        pool.launch = fixture;
        for (input, reason) in [
            ("crash", "exited"),
            ("hang", "timed out"),
            ("broken", "invalid renderer JSON"),
        ] {
            let (bad, good) = tokio::join!(biased; send(&pool, input), send(&pool, "good"));
            let error = bad.unwrap_err();
            assert!(
                error.contains("example.md") && error.contains(reason),
                "{error}"
            );
            assert!(String::from_utf8(good.unwrap()).unwrap().contains("ok"));
        }
        pool.shutdown().await;
    }

    #[tokio::test]
    async fn mismatch_refuses_input() {
        let mut pool = Pool::new(1);
        pool.launch = || script(r#"echo '{"version":"9","contract":4}'"#);
        assert!(
            send(&pool, "test")
                .await
                .unwrap_err()
                .contains("expected 0.1.0 contract 4, got 9 contract 4")
        );
        pool.launch = || script(r#"echo '{"version":"0.1.0","contract":3}'"#);
        assert!(
            send(&pool, "test")
                .await
                .unwrap_err()
                .contains("contract 3")
        );
    }

    #[tokio::test]
    async fn oversized_input_never_starts_a_worker() {
        let mut pool = Pool::new(1);
        pool.launch = || panic!("unexpected launch");
        assert!(
            send(&pool, &"x".repeat(SOURCE_LIMIT + 1))
                .await
                .unwrap_err()
                .contains("8 MiB")
        );
        assert!(
            send(&pool, &"\0".repeat(3 * MIB))
                .await
                .unwrap_err()
                .contains("16 MiB")
        );
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn early_parent_exit() {
        const PID_FILE: &str = "LIVEVIEW_TEST_WORKER_PID";
        if let Some(file) = env::var_os(PID_FILE) {
            let mut worker =
                Worker::start(script("echo ready; while :; do :; done").unwrap()).unwrap();
            worker.line(100).await.unwrap();
            fs::write(file, worker.child.id().unwrap().to_string()).unwrap();
            std::process::exit(0);
        }
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("pid");
        let status = Command::new(env::current_exe().unwrap())
            .args(["--exact", "content::document::tests::early_parent_exit"])
            .env(PID_FILE, &file)
            .stdout(Stdio::null())
            .status()
            .await
            .unwrap();
        assert!(status.success());
        let pid = fs::read_to_string(file).unwrap();
        for _ in 0..100 {
            match fs::read_to_string(format!("/proc/{pid}/stat")) {
                Err(_) => return,
                Ok(stat) if stat.contains(") Z ") => return,
                _ => tokio::time::sleep(Duration::from_millis(10)).await,
            }
        }
        panic!("worker {pid} survived its parent");
    }
}
