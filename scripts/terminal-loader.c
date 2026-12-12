// Runs inside the pinned x86-64 guest, never on the host. Serve just one
// immutable file from reserved guest RAM. No project or host filesystem mount.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <grp.h>
#include <linux/fuse.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/mount.h>
#include <sys/stat.h>
#include <sys/uio.h>
#include <unistd.h>

#define OFFSET (1024ULL << 20)
#define SIZE 322582704
#define MAX_READ (128 << 10)

static void fail(const char *what) {
    perror(what);
    puts("OMP_FAIL loader");
    exit(1);
}

static void serve(int fd, const char *image) {
    const volatile char *ready = image + SIZE;
    if (setgroups(0, NULL) || setgid(1000) || setuid(1000)) fail("drop uid");
    const struct fuse_init_out init = {
        .major = 7, .minor = 31, .max_readahead = MAX_READ,
        .flags = FUSE_ASYNC_READ | FUSE_BIG_WRITES, .max_write = 4096,
    };
    const struct fuse_entry_out file = {
        .nodeid = 2, .entry_valid = 3600, .attr_valid = 3600,
        .attr = {.ino = 2, .mode = S_IFREG | 0555, .nlink = 1, .size = SIZE},
    };
    const struct fuse_open_out opened = {.open_flags = FOPEN_KEEP_CACHE};
    static _Alignas(8) unsigned char request[16384];
    for (;;) {
        ssize_t n = read(fd, request, sizeof(request));
        if (n < 0 && errno == EINTR) continue;
        if (n < (ssize_t)sizeof(struct fuse_in_header)) fail("read fuse");
        const struct fuse_in_header *in = (const void *)request;
        const void *arg = in + 1;
        struct fuse_out_header out = {.unique = in->unique};
        struct fuse_attr_out attr = {.attr_valid = 3600, .attr = file.attr};
        struct iovec data = {0};
        switch (in->opcode) {
        case FUSE_INIT:
            data = (struct iovec){(void *)&init, sizeof(init)};
            break;
        case FUSE_LOOKUP:
            if (in->nodeid != FUSE_ROOT_ID || strcmp(arg, "omp"))
                out.error = -ENOENT;
            else data = (struct iovec){(void *)&file, sizeof(file)};
            break;
        case FUSE_GETATTR:
            if (in->nodeid == FUSE_ROOT_ID)
                attr.attr = (struct fuse_attr){.ino = 1, .mode = S_IFDIR | 0555, .nlink = 2};
            data = (struct iovec){&attr, sizeof(attr)};
            break;
        case FUSE_OPEN:
            if (!*ready) {
                puts("OMP_LOAD");
                fflush(stdout);
                for (int i = 0; i < 3000 && !*ready; ++i) usleep(10000);
                if (!*ready) fail("OMP transfer timeout");
            }
            data = (struct iovec){(void *)&opened, sizeof(opened)};
            break;
        case FUSE_READ: {
            const struct fuse_read_in *part = arg;
            if (part->offset >= SIZE) break;
            size_t size = SIZE - part->offset;
            if (size > part->size) size = part->size;
            // FUSE pins reply pages. PFN-mapped device memory cannot be
            // pinned, so stage only the requested range in ordinary RAM.
            static char buffer[MAX_READ];
            if (size > sizeof(buffer)) {
                out.error = -EINVAL;
                break;
            }
            memcpy(buffer, image + part->offset, size);
            data = (struct iovec){buffer, size};
            break;
        }
        case FUSE_FLUSH: case FUSE_RELEASE: break;
        case FUSE_FORGET: case FUSE_BATCH_FORGET: continue;
        case FUSE_DESTROY: return;
        default: out.error = -ENOSYS;
        }
        out.len = sizeof(out) + data.iov_len;
        struct iovec reply[] = {{&out, sizeof(out)}, data};
        if (writev(fd, reply, 2) < 0 && errno != ENOENT) fail("reply fuse");
    }
}

int main(void) {
    int mem = open("/dev/mem", O_RDONLY | O_CLOEXEC);
    if (mem < 0) fail("reserved RAM");
    const char *image = mmap(NULL, SIZE + 1, PROT_READ, MAP_SHARED, mem, OFFSET);
    close(mem);
    if (image == MAP_FAILED) fail("map OMP");
    int fd = open("/dev/fuse", O_RDWR | O_CLOEXEC);
    if (fd < 0 || mkdir("/opt", 0755) || chmod("/opt", 0755)) fail("fuse");
    char options[160];
    snprintf(options, sizeof(options),
        "fd=%d,rootmode=40555,user_id=0,group_id=0,allow_other,default_permissions,max_read=%d",
        fd, MAX_READ);
    if (mount("omp", "/opt", "fuse", MS_RDONLY | MS_NOSUID | MS_NODEV, options))
        fail("mount omp");
    pid_t pid = fork();
    if (pid < 0) fail("fork");
    if (!pid) {
        serve(fd, image);
        return 0;
    }
    execl("/staging/terminal", "terminal", NULL);
    fail("terminal");
}
