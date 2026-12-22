// Probe-only guest launcher and sampler; never built into production assets.
#define _GNU_SOURCE
#include <ctype.h>
#include <dirent.h>
#include <errno.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

static long long uptime_ms(void) {
    struct timespec t;
    if (clock_gettime(CLOCK_BOOTTIME, &t)) _exit(1);
    return t.tv_sec * 1000LL + t.tv_nsec / 1000000;
}

static void debug_path(char *out, size_t size, long pid, const char *ext) {
    const char *config = getenv("PI_CONFIG_DIR");
    snprintf(out, size, "%s/%s/debug/%ld.%s", getenv("HOME"),
             config && *config ? config : ".omp", pid, ext);
}

static int request_profile(pid_t pid) {
    char path[1024];
    debug_path(path, sizeof path, pid, "ready");
    if (access(path, F_OK)) return 0;
    debug_path(path, sizeof path, pid, "json");
    FILE *f = fopen(path, "w");
    if (!f) return -1;
    fputs("{\"action\":\"profile\",\"seconds\":20,\"id\":\"v86-probe\"}\n", f);
    if (fclose(f)) return -1;
    return kill(pid, SIGUSR2) ? -1 : 1;
}

static void dump(FILE *out, const char *file, size_t limit) {
    FILE *f = fopen(file, "r");
    if (!f) return;
    char buf[4096];
    while (limit) {
        size_t n = fread(buf, 1, limit < sizeof buf ? limit : sizeof buf, f);
        if (!n) break;
        fwrite(buf, 1, n, out);
        limit -= n;
    }
    fclose(f);
}

static int debug_result(FILE *out, long pid) {
    char done[1024], json[8192], report[1024];
    debug_path(done, sizeof done, pid, "done");
    fputs("\n=== DEBUG RESULT ===\n", out);
    FILE *f = fopen(done, "r");
    if (!f) return 0;
    size_t n = fread(json, 1, sizeof json - 1, f);
    fclose(f);
    json[n] = 0;
    fprintf(out, "%s\n", json);
    const char *key = strstr(json, "\"path\"");
    const char *start = key ? strchr(key + 6, '"') : NULL;
    const char *end = start ? strchr(++start, '"') : NULL;
    if (!end || (size_t)(end - start) > sizeof report - 32) return 0;
    int length = (int)(end - start);
    snprintf(report, sizeof report, "%.*s/summary.md", length, start);
    fputs("=== JS SUMMARY ===\n", out);
    dump(out, report, 32768);
    return 0;
}

static int collect(const char *trace) {
    char header[256] = "", snapshot[256];
    long pid;
    FILE *f = fopen(trace, "r");
    if (!f) { perror(trace); return 1; }
    int valid = fgets(header, sizeof header, f) && sscanf(header, "pid,%ld", &pid) == 1;
    fclose(f);
    if (!valid) { fprintf(stderr, "Invalid process trace header: %s\n", header); return 1; }
    printf("=== CLOCK ===\n%lld\n=== PROC ===\n", uptime_ms());
    dump(stdout, trace, 1024 * 1024);
    snprintf(snapshot, sizeof snapshot, "%s.js", trace);
    if (access(snapshot, F_OK)) debug_result(stdout, pid);
    else dump(stdout, snapshot, 48 * 1024);
    return 0;
}
static long long status_value(const char *text, const char *key) {
    const char *p = strstr(text, key);
    return p ? strtoll(p + strlen(key), NULL, 10) : -1;
}

static int row(FILE *out, const char *dir, const char *kind, long id, long long ms) {
    char path[128], stat[2048], status[8192] = {0};
    snprintf(path, sizeof path, "%s/stat", dir);
    FILE *f = fopen(path, "r");
    if (!f) return 0;
    size_t n = fread(stat, 1, sizeof stat - 1, f);
    fclose(f);
    stat[n] = 0;
    char *name = strchr(stat, '('), *end = strrchr(stat, ')');
    if (!name || !end || end <= name) return 0;
    *end = 0;
    for (char *p = ++name; *p; p++)
        if ((unsigned char)*p < 32 || (unsigned char)*p > 126 || *p == ',' || *p == '"') *p = '_';
    char *save;
    char *state = strtok_r(end + 1, " ", &save);
    if (!state || *state == 'Z') return 0;
    long long v[25] = {0};
    for (int i = 4; i <= 24; i++) {
        char *p = strtok_r(NULL, " ", &save);
        if (!p) return 0;
        if (i == 10 || i == 12 || i == 14 || i == 15 || i == 20 || i == 23 || i == 24)
            v[i] = strtoll(p, NULL, 10);
    }
    snprintf(path, sizeof path, "%s/status", dir);
    f = fopen(path, "r");
    if (f) {
        n = fread(status, 1, sizeof status - 1, f);
        fclose(f);
        status[n] = 0;
    }
    fprintf(out, "%s,%lld,%ld,%s,%c,%lld,%lld,%lld,%lld,%lld,%lld,%lld,%lld,%lld\n",
            kind, ms, id, name, *state, v[14], v[15], v[10], v[12], v[20], v[23], v[24],
            status_value(status, "\nvoluntary_ctxt_switches:"),
            status_value(status, "\nnonvoluntary_ctxt_switches:"));
    return 1;
}

static void sample(pid_t pid, const char *file, FILE *out) {
    char proc[48], tasks[64];
    snprintf(proc, sizeof proc, "/proc/%ld", (long)pid);
    snprintf(tasks, sizeof tasks, "%s/task", proc);
    int requested = 0, completed = 0;
    char done[1024];
    debug_path(done, sizeof done, pid, "done");
    for (int i = 0; i < 360; i++) {
        long long ms = uptime_ms();
        if (!requested) {
            requested = request_profile(pid);
            if (requested) fprintf(out, "jsRequest,%lld,%d\n", ms, requested);
        }
        if (requested > 0 && !completed && !access(done, F_OK)) {
            char snapshot[256];
            snprintf(snapshot, sizeof snapshot, "%s.js", file);
            FILE *report = fopen(snapshot, "w");
            if (report) {
                debug_result(report, pid);
                fclose(report);
                completed = 1;
                fprintf(out, "jsDone,%lld\n", ms);
            }
        }
        if (!row(out, proc, "process", pid, ms)) break;
        DIR *dir = i % 2 == 0 ? opendir(tasks) : NULL;
        if (dir) {
            struct dirent *entry;
            int count = 0;
            while (count < 16 && (entry = readdir(dir))) {
                if (!isdigit((unsigned char)entry->d_name[0])) continue;
                long tid = strtol(entry->d_name, NULL, 10);
                char path[100];
                snprintf(path, sizeof path, "%s/%ld", tasks, tid);
                count += row(out, path, "thread", tid, ms);
            }
            closedir(dir);
        }
        fflush(out);
        struct timespec pause = {.tv_sec = 1};
        while (nanosleep(&pause, &pause) && errno == EINTR) {}
    }
    fclose(out);
    _exit(0);
}

int main(int argc, char **argv) {
    if (argc == 3 && !strcmp(argv[1], "collect")) return collect(argv[2]);
    if (argc != 2) return 2;
    pid_t pid = getpid();
    FILE *out = fopen(argv[1], "w");
    if (!out) { perror(argv[1]); return 1; }
    fprintf(out, "pid,%ld,clockTicksPerSecond,%ld,pageBytes,%ld,intervalMs,1000,maxSamples,360,threadIntervalMs,2000,maxThreads,16\n",
            (long)pid, sysconf(_SC_CLK_TCK), sysconf(_SC_PAGESIZE));
    fputs("kind,guestUptimeMs,id,comm,state,userTicks,systemTicks,minorFaults,majorFaults,threads,virtualBytes,rssPages,voluntarySwitches,involuntarySwitches\n", out);
    if (fflush(out)) { perror(argv[1]); return 1; }
    pid_t sampler = fork();
    if (sampler < 0) { perror("profile fork"); return 1; }
    if (sampler == 0) {
        close(STDIN_FILENO);
        close(STDOUT_FILENO);
        close(STDERR_FILENO);
        sample(pid, argv[1], out);
    }
    fclose(out);
    printf("\nOMP_PROFILE_CLOCK %lld\n", uptime_ms());
    fflush(stdout);
    execl("/usr/bin/omp", "omp", (char *)NULL);
    perror("profile exec omp");
    return 1;
}
