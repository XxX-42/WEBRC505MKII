"""Run from repo root: python bench/track-sync/build.py [--refresh]"""
import hashlib, os, pathlib, shutil, subprocess, sys, zipfile
P = pathlib.Path
here = P(__file__).resolve().parent
root = here.parents[1]
engine = P("native-mvp/engine-cpp")
base = "3dde6092e989168132683698210655b93ca6bb2c"
def run(*args):
    print(">", *args, flush=True)
    subprocess.run(args, cwd=root, check=True)
def sync(src, dst):
    if not dst.is_file() or dst.read_bytes() != src.read_bytes():
        dst.parent.mkdir(exist_ok=True, parents=True)
        shutil.copyfile(src, dst)
def digest(folder):
    h = hashlib.sha256()
    for name in ("include", "src", "third_party/signalsmith", "tests/support", "tests/native_benchmark_access.hpp", "tests/native_alloc_tracker.cpp", "tests/native_alloc_tracker.hpp","CMakeLists.txt"):
        path = folder / name
        for f in sorted(path.rglob("*")) if path.is_dir() else [path]:
            if f.is_file():
                h.update(f.relative_to(folder).as_posix().encode())
                h.update(f.read_bytes().replace(b"\r\n",b"\n"))
    return h.hexdigest()
if "--check" in sys.argv:
    for path in [root/engine, here/"current"/engine, here/"base"/engine]:
        print(path, digest(path))
    raise SystemExit
vc = P(os.environ.get("V7_VS", "D:/Applications/VisualStudio"))
ninja = vc/"Common7/IDE/CommonExtensions/Microsoft/CMake/Ninja/ninja.exe"
vcvars = vc/"VC/Auxiliary/Build/vcvars64.bat"
env = subprocess.check_output(f'call "{vcvars}" >nul && set', shell=True, text=True, errors="replace")
for line in env.splitlines():
    if "=" in line and not line.startswith("="):
        key, value = line.split("=",1)
        if key.upper() in ("PATH","INCLUDE","LIB","LIBPATH","WINDOWSSDKDIR","VCTOOLSINSTALLDIR","WINDOWSSDKVERSION","UCRTVERSION","VCINSTALLDIR"): os.environ[key] = value
os.environ["CMAKE_BUILD_PARALLEL_LEVEL"]="1"
if not (here/"base"/engine/"CMakeLists.txt").is_file():
    run("git","archive", "--format=zip", "-o", here/"base.zip",base,engine.as_posix())
    with zipfile.ZipFile(here/"base.zip") as zip:
        zip.extractall(here/"base")
if "--refresh" in sys.argv or not (here/"current"/engine/"CMakeLists.txt").is_file():
    for source in (root/engine).rglob("*"):
        if source.is_file():
            sync(source,here/"current"/source.relative_to(root))
for ver in ["base", "current"]:
    path = here/ver/engine
    out = here/("build-"+ver)
    recipe = (path/"CMakeLists.txt").read_text(encoding="utf-8")
    portable = recipe[recipe.index("set(native_portable_sources"):].split(")",1)[0]+")"
    cmake = """cmake_minimum_required(VERSION 3.21)
project(v7 LANGUAGES CXX)
set(CMAKE_CXX_STANDARD 17)
add_compile_options(/utf-8 /Zc:lambda)
add_compile_definitions(NATIVE_CALLBACK_NO_HARDWARE=1)
include_directories(native-mvp/engine-cpp/tests/support native-mvp/engine-cpp/include)
include_directories(SYSTEM native-mvp/engine-cpp/third_party/signalsmith/include)
""" + portable + """
add_library(callback STATIC ${native_portable_sources} src/native_audio_core.cpp src/native_loop_frame_scheduler.cpp)
add_executable(v7 ../v7.cpp native-mvp/engine-cpp/tests/native_alloc_tracker.cpp)
target_include_directories(v7 PRIVATE native-mvp/engine-cpp/tests)
target_link_libraries(v7 PRIVATE callback)
target_link_options(v7 PRIVATE /STACK:16777216)
""" + ("target_compile_definitions(v7 PRIVATE V7_CURRENT=1)\n" if ver=="current" else "")
    wrapper = here/ver
    (wrapper/"CMakeLists.txt").write_text(cmake.replace("src/", "native-mvp/engine-cpp/src/"), encoding="utf-8")
    print(ver, digest(path), flush=True)
    run("cmake","-S",wrapper,"-B",out,"-G","Ninja","-DCMAKE_BUILD_TYPE=Release",f"-DCMAKE_MAKE_PROGRAM={ninja}")
    run("cmake","--build",out,"--parallel","1","--target","callback" if "--libs" in sys.argv else "v7")
