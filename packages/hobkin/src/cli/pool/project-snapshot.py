"""Write only regular files from one private worker workspace to the supplied archive fd."""
import os
import resource
import signal
import stat
import sys
import tarfile
from contextlib import contextmanager

MIB = 1024 * 1024
DIRECTORY = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW


@contextmanager
def opened(path, flags, parent=None):
    fd = os.open(path, flags, dir_fd=parent)
    try:
        yield fd
    finally:
        os.close(fd)


@contextmanager
def regular_file(name, directory):
    if sys.platform == 'linux':
        # Pin without opening a driver/FIFO if the entry was replaced between stat and open.
        with opened(name, os.O_PATH | os.O_NOFOLLOW, directory) as pin:
            info = os.fstat(pin)
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                raise ValueError('Workspace contains a link or a non-regular file.')
            with opened(f'/proc/self/fd/{pin}', os.O_RDONLY | os.O_NONBLOCK) as reader:
                yield reader
    else:
        with opened(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, directory) as reader:
            yield reader


def mount(fd):
    if sys.platform == 'linux':
        with open(f'/proc/self/fdinfo/{fd}', encoding='ascii') as info:
            for line in info:
                if line.startswith('mnt_id:'):
                    return int(line.split()[1])
        raise ValueError('Cannot verify the workspace mount.')
    return os.fstat(fd).st_dev  # Non-Linux filesystem fixtures; the native runner is Linux-only.


def snapshot(root, cwd):
    if not os.path.isabs(root) or os.path.realpath(root) != root or root == '/':
        raise ValueError('Use the real private worker workspace, not a link.')
    fd = os.open('/', DIRECTORY)
    try:
        for part in root[1:].split('/'):
            parent_mount = mount(fd)
            child = os.open(part, DIRECTORY, dir_fd=fd)
            os.close(fd)
            fd = child
        info = os.fstat(fd)
        if info.st_uid != os.getuid() or info.st_mode & 0o077 or mount(fd) != parent_mount:
            raise ValueError('Use a private, worker-owned workspace directory on its original mount.')
        root_mount = mount(fd)
        count, total, found_cwd = 0, 0, cwd == '.'

        def visit(directory, prefix, depth):
            nonlocal count, total, found_cwd
            before = os.fstat(directory)
            with os.scandir(directory) as entries:
                for entry in entries:
                    if entry.name.lower() == '.git':
                        continue
                    path = prefix + entry.name
                    count += 1
                    if count > 8192 or depth > 64 or len(path.encode('utf8')) > 1024:
                        raise ValueError('Workspace exceeds the entry count, nesting or path limit.')
                    expected = entry.stat(follow_symlinks=False)
                    is_dir = stat.S_ISDIR(expected.st_mode)
                    if not is_dir and (not stat.S_ISREG(expected.st_mode) or expected.st_nlink != 1):
                        raise ValueError('Workspace contains a link or a non-regular file.')
                    handle = opened(entry.name, DIRECTORY, directory) if is_dir else regular_file(entry.name, directory)
                    with handle as child:
                        actual = os.fstat(child)
                        if not os.path.samestat(expected, actual) or actual.st_ctime_ns != expected.st_ctime_ns or mount(child) != root_mount:
                            raise ValueError('A workspace entry changed or crossed a mount.')
                        header = tarfile.TarInfo(path)
                        header.mtime = int(actual.st_mtime)
                        header.mode = 0o700 if is_dir or actual.st_mode & 0o111 else 0o600
                        if is_dir:
                            header.type = tarfile.DIRTYPE
                            archive.addfile(header)
                            found_cwd |= path == cwd
                            visit(child, path + '/', depth + 1)
                        else:
                            header.size = actual.st_size
                            total += header.size
                            if header.size > 16 * MIB or total > 64 * MIB:
                                raise ValueError('Workspace exceeds the 16 MiB file or 64 MiB total size limit.')
                            with os.fdopen(child, 'rb', closefd=False) as data:
                                archive.addfile(header, data)
                        if os.fstat(child).st_ctime_ns != actual.st_ctime_ns:
                            raise ValueError('Workspace changed while taking the snapshot.')
            if os.fstat(directory).st_ctime_ns != before.st_ctime_ns:
                raise ValueError('Workspace changed while taking the snapshot.')

        with tarfile.open(fileobj=sys.stdout.buffer, mode='w|') as archive:
            visit(fd, '', 1)
        if not found_cwd:
            raise ValueError('Working directory is not in the workspace.')
    finally:
        os.close(fd)


if __name__ == '__main__':
    try:
        signal.alarm(30)  # Also bounds this helper if its parent exits before cancelling it.
        resource.setrlimit(resource.RLIMIT_FSIZE, (96 * MIB, 96 * MIB))
        snapshot(sys.argv[1], sys.argv[2])
    except ValueError as error:
        sys.exit(str(error))
    except OSError as error:
        sys.exit(f'Could not read the private workspace snapshot (errno {error.errno}).')
