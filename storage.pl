#!/usr/bin/perl
# Omaslots storage helper (0.6.3). The only code that reads, writes, checks
# or opens the notes (~/Documents/Omaslots/1.md … 9.md) and state.json.
# Service.qml runs it as
#
#   perl -- <plugin dir>/storage.pl MODE ARGS...
#
# Modes (folders are absolute paths, names are 1.md … 9.md or state.json):
#   setup DIR...          create what is missing of each folder (700), check it
#   read  DIR NAME...     one JSON object: each file's status, text and stat
#   stat  DIR NAME...     the same without opening anything (change detection)
#   write DIR NAME SIZE   replace NAME with exactly SIZE bytes read from stdin
#   open  DIR NAME        check NAME as read does, then run omarchy-launch-editor
#
# The anchored walk (the 0.6.3 fix): a folder is never looked up by its
# absolute path. The walk starts at "/" and, one component at a time, lstats
# the component relative to the folder it is already in, accepts only a real
# directory (not a link) owned by root or by us that nobody else can write
# (no group/other write bit; a sticky world-writable folder like /tmp is
# refused too), enters it with chdir, and checks that the folder it landed in
# is the one it lstat'ed (same dev/ino: a swap in between is caught). The last
# folder must also be ours with mode exactly 700. Since no ancestor can be
# replaced by anyone but us or root, and every later file operation is
# relative to the entered folder, the path can't be redirected after the
# check. A file is opened with O_NOFOLLOW and the opened handle itself is
# checked (regular, ours, same dev/ino as the entry checked a moment before).
#
# Test hooks. They can only make the helper stricter or slower, never looser:
#   OMASLOTS_TEST_DENY_UID=<uid>   folders owned by <uid> are refused, as if
#       they belonged to someone else (a test can't create root- or
#       other-owned folders, so it denies its own uid instead).
#   OMASLOTS_TEST_PAUSE=<fifo>     read, write and open block reading one line
#       from <fifo> right after the walk and the entry's lstat, before the
#       open/temp file/rename, so a test can swap the file or the folder in
#       between. Unset (or unopenable), nothing waits.

use strict;
use warnings;
use Fcntl qw(O_RDONLY O_WRONLY O_CREAT O_EXCL O_NOFOLLOW O_NONBLOCK O_NOCTTY S_ISDIR S_ISREG);
use Encode ();
use JSON::PP ();

umask 077;
binmode STDIN;
binmode STDOUT;
binmode STDERR;

my $EUID = $> + 0;
# Bigger files are reported as "toolarge", never cut short. A note is at most
# 1,000,000 UTF-16 units (NotesModel.MaxNoteLength), under 3 MB of UTF-8.
my $MAX_BYTES = 4 * 1024 * 1024;

my $DENY_UID = -1;
if (defined $ENV{OMASLOTS_TEST_DENY_UID} && $ENV{OMASLOTS_TEST_DENY_UID} =~ /\A[0-9]+\z/) {
  $DENY_UID = $ENV{OMASLOTS_TEST_DENY_UID} + 0;
}

# ------------------------------------------------------------------ helpers

sub usage {
  my ($why) = @_;
  print STDERR "omaslots storage: " . (defined $why ? $why : 'bad arguments') . "\n";
  print STDERR "usage: storage.pl setup DIR... | read DIR NAME... | stat DIR NAME... | write DIR NAME SIZE | open DIR NAME\n";
  exit 2;
}

sub name_ok {
  my ($name) = @_;
  return defined $name && $name =~ /\A(?:[1-9]\.md|state\.json)\z/ ? 1 : 0;
}

sub emit {
  my ($obj) = @_;
  print STDOUT JSON::PP->new->utf8->canonical->encode($obj), "\n";
  return;
}

# Sub-second mtimes (Time::HiRes, part of core perl) when it can stat both a
# path and a handle; otherwise whole seconds. Decided once, so read, stat and
# write always report the same mtime for the same file.
my $HIRES;
sub hires {
  return $HIRES if defined $HIRES;
  $HIRES = 0;
  eval {
    require Time::HiRes;
    open(my $t, '<', '/dev/null') or die "no /dev/null\n";
    my @h = Time::HiRes::stat($t);
    my @p = Time::HiRes::lstat('/');
    close($t);
    $HIRES = 1 if @h == 13 && @p == 13;
    1;
  };
  return $HIRES;
}

# lstat of a name relative to the current folder; $! is set when it fails.
sub lst {
  my ($name) = @_;
  if (hires()) {
    my @s = Time::HiRes::lstat($name);
    return @s if @s == 13;
  }
  return lstat($name);
}

# fstat of an open handle.
sub fst {
  my ($fh) = @_;
  if (hires()) {
    my @s = Time::HiRes::stat($fh);
    return @s if @s == 13;
  }
  return stat($fh);
}

sub same_file {
  my ($x, $y) = @_;
  return (@$x && @$y && $x->[0] == $y->[0] && $x->[1] == $y->[1]) ? 1 : 0;
}

sub entry_info {
  my ($s) = @_;
  return {
    status => 'ok',
    mtime  => int($s->[9] * 1000),
    size   => $s->[7] + 0,
    ino    => $s->[0] . ':' . $s->[1],
  };
}

sub test_pause {
  my $fifo = $ENV{OMASLOTS_TEST_PAUSE};
  return unless defined $fifo && $fifo ne '';
  open(my $p, '<', $fifo) or return;
  my $line = <$p>;
  close($p);
  return;
}

# ------------------------------------------------------------------ the walk

# Why a folder (its lstat) is refused, or '' when it is fine.
sub dir_problem {
  my ($st, $final) = @_;
  return 'not a real folder (a link, a file or something else)' unless @$st && S_ISDIR($st->[2]);
  my $uid = $st->[4];
  return 'owned by a user this check refuses (test hook)' if $uid == $DENY_UID;
  if ($final) {
    return 'not owned by you' unless $uid == $EUID;
    return 'its mode is not exactly 700' unless ($st->[2] & 07777) == 0700;
  } else {
    return 'not owned by you or root' unless $uid == 0 || $uid == $EUID;
    return 'writable by group or others' if $st->[2] & 022;
  }
  return '';
}

# Enters DIR one checked component at a time (see the header). With $create,
# a MISSING component is created (700) inside the already entered folder and
# then checked like any other; an existing one that fails is never repaired.
# Returns ([dev, ino] of DIR, '', '') with DIR as the current folder, or
# (undef, the refused path, why).
sub walk {
  my ($dir, $create) = @_;
  return (undef, (defined $dir ? $dir : ''), 'not an absolute path') unless defined $dir && $dir =~ m{\A/};
  return (undef, $dir, 'the path has a control character') if $dir =~ /[\0\n\r]/;
  my @parts = grep { length($_) } split(m{/+}, $dir);
  for my $c (@parts) {
    return (undef, $dir, "the path has a '.' or '..' part") if $c eq '.' || $c eq '..';
  }
  chdir('/') or return (undef, '/', "cannot enter it: $!");
  my @l = lstat('/');
  my $why = dir_problem(\@l, !@parts);
  return (undef, '/', $why) if $why;
  my @s = stat('.');
  return (undef, '/', 'it changed while being entered') unless same_file(\@s, \@l);
  my $at = '';
  for my $i (0 .. $#parts) {
    my $c = $parts[$i];
    my $final = $i == $#parts;
    $at .= '/' . $c;
    @l = lstat($c);
    if (!@l) {
      return (undef, $at, "cannot check it: $!") unless $!{ENOENT};
      return (undef, $at, 'it does not exist') unless $create;
      mkdir($c, 0700) or return (undef, $at, "could not create it: $!");
      @l = lstat($c);
      return (undef, $at, "cannot check it: $!") unless @l;
    }
    $why = dir_problem(\@l, $final);
    return (undef, $at, $why) if $why;
    chdir($c) or return (undef, $at, "cannot enter it: $!");
    @s = stat('.');
    return (undef, $at, 'it changed while being entered') unless same_file(\@s, \@l);
  }
  return ([$s[0], $s[1]], '', '');
}

# ------------------------------------------------------------------ entries

# One entry of the entered folder. Without $want_text: lstat only. With it:
# opened without following links, and the OPENED handle is checked and read.
sub check_entry {
  my ($name, $want_text) = @_;
  my @l = lst($name);
  if (!@l) {
    return { status => 'missing' } if $!{ENOENT};
    return { status => 'unsafe' };
  }
  return { status => 'unsafe' } unless S_ISREG($l[2]) && $l[4] == $EUID;
  return entry_info(\@l) unless $want_text;
  test_pause();
  my $fh;
  sysopen($fh, $name, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_NOCTTY) or return { status => 'unsafe' };
  my @f = fst($fh);
  unless (@f && S_ISREG($f[2]) && $f[4] == $EUID && same_file(\@f, \@l)) {
    close($fh);
    return { status => 'unsafe' };
  }
  if ($f[7] > $MAX_BYTES) {
    close($fh);
    return { status => 'toolarge' };
  }
  binmode($fh);
  my $buf = '';
  while (1) {
    my $n = sysread($fh, $buf, 65536, length($buf));
    if (!defined $n) {
      next if $!{EINTR};
      close($fh);
      return { status => 'unsafe' };
    }
    last if $n == 0;
    if (length($buf) > $MAX_BYTES) {
      close($fh);
      return { status => 'toolarge' };
    }
  }
  close($fh);
  my $info = entry_info(\@f);
  # Invalid UTF-8 becomes U+FFFD, as the editor showed it before.
  $info->{text} = Encode::decode('UTF-8', $buf);
  return $info;
}

# A save may replace a missing entry or a regular file of ours, nothing else.
sub entry_writable {
  my ($name) = @_;
  my @l = lstat($name);
  if (!@l) {
    return $!{ENOENT} ? 1 : 0;
  }
  return (S_ISREG($l[2]) && $l[4] == $EUID) ? 1 : 0;
}

# ------------------------------------------------------------------ modes

sub cmd_setup {
  my @dirs = @_;
  usage('setup needs at least one folder') unless @dirs;
  for my $d (@dirs) {
    my ($id, $at, $why) = walk($d, 1);
    next if $id;
    print STDOUT "$at\n";
    print STDERR "omaslots: $at: $why; not touching it\n";
    exit 1;
  }
  exit 0;
}

sub cmd_list {
  my ($want_text, $dir, @names) = @_;
  usage('a folder and at least one name are needed') unless defined $dir && @names;
  for my $n (@names) { usage('bad name') unless name_ok($n) }
  my ($id, $at, $why) = walk($dir, 0);
  unless ($id) {
    print STDERR "omaslots: $at: $why; not reading it\n";
    emit({ dir => 'unsafe', files => {} });
    exit 1;
  }
  my %files;
  for my $n (@names) { $files{$n} = check_entry($n, $want_text) }
  emit({ dir => 'ok', files => \%files });
  exit 0;
}

# The temp file this run created (relative to the entered folder), removed
# on any failure. Only ever our own temp file.
my $TEMP;

sub write_fail {
  my ($msg) = @_;
  if (defined $TEMP) {
    unlink($TEMP);
    $TEMP = undef;
  }
  print STDERR "omaslots: not saved: $msg\n";
  exit 1;
}

sub cmd_write {
  usage('write needs DIR NAME SIZE') unless @_ == 3;
  my ($dir, $name, $size) = @_;
  $SIG{$_} = sub { write_fail('interrupted') } for qw(HUP INT TERM PIPE);
  write_fail('bad name') unless name_ok($name);
  write_fail('bad size') unless defined $size && $size =~ /\A[0-9]{1,10}\z/;
  $size = $size + 0;
  write_fail('the text is too large') if $size > $MAX_BYTES;

  # The whole text first: a cut-off stdin never replaces a note.
  my $data = '';
  while (1) {
    my $n = sysread(STDIN, $data, 65536, length($data));
    if (!defined $n) {
      next if $!{EINTR};
      write_fail("cannot read the text: $!");
    }
    last if $n == 0;
    write_fail('more text than announced') if length($data) > $size;
  }
  write_fail('the text was cut short') unless length($data) == $size;

  my ($id, $at, $why) = walk($dir, 0);
  write_fail("$at: $why") unless $id;
  entry_writable($name) or write_fail("$dir/$name is a link or not a regular file of yours");
  test_pause();

  my $fh;
  for my $try (1 .. 32) {
    my $cand = '.' . $name . '.' . sprintf('%x%08x%08x', $$, int(rand(4294967295)), int(rand(4294967295)));
    if (sysopen($fh, $cand, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_NOCTTY, 0600)) {
      $TEMP = $cand;
      last;
    }
    write_fail("no temp file in $dir: $!") unless $!{EEXIST};
  }
  write_fail("no temp file in $dir") unless defined $TEMP;
  binmode($fh);
  my $off = 0;
  my $len = length($data);
  while ($off < $len) {
    my $n = syswrite($fh, $data, $len - $off, $off);
    if (!defined $n) {
      next if $!{EINTR};
      write_fail("write failed: $!");
    }
    $off += $n;
  }
  my @t = fst($fh);
  write_fail('temp file check failed')
    unless @t && S_ISREG($t[2]) && $t[4] == $EUID && ($t[2] & 07777) == 0600 && $t[7] == $size;
  close($fh) or write_fail("close failed: $!");

  # Still the folder the walk entered, and the entry is still replaceable.
  my @d = stat('.');
  write_fail("$dir changed during the save") unless @d && $d[0] == $id->[0] && $d[1] == $id->[1];
  entry_writable($name) or write_fail("$dir/$name is a link or not a regular file of yours");
  # rename() replaces the entry itself (a link swapped in is replaced, never
  # followed), inside the entered folder.
  rename($TEMP, $name) or write_fail("rename failed: $!");
  $TEMP = undef;
  my @n = lstat($name);
  unless (same_file(\@n, \@t)) {
    print STDERR "omaslots: not saved: $dir/$name changed right after the save\n";
    exit 1;
  }
  # What the file is now, so the service doesn't take its own save for an
  # outside change.
  emit(entry_info(\@t));
  exit 0;
}

# Residual: the editor itself opens the file by its absolute path (it can't
# be handed our checked handle). That launch is user initiated and the path
# was just verified, but a swap after this check and before the editor opens
# the file is not covered; neither is the editor creating a missing file.
sub cmd_open {
  usage('open needs DIR NAME') unless @_ == 2;
  my ($dir, $name) = @_;
  my $fail = sub {
    print STDERR "omaslots: not opening $dir/$name: $_[0]\n";
    exit 1;
  };
  $fail->('bad name') unless defined $name && $name =~ /\A[1-9]\.md\z/;
  my ($id, $at, $why) = walk($dir, 0);
  $fail->("$at: $why") unless $id;
  my $r = check_entry($name, 1);
  $fail->('a link or not a regular file of yours') unless $r->{status} eq 'ok' || $r->{status} eq 'missing';
  my $path = $dir;
  $path =~ s{/+\z}{};
  $path .= '/' . $name;
  # A list exec: no shell, PATH lookup only for the program name.
  exec('omarchy-launch-editor', $path) or $fail->("could not start omarchy-launch-editor: $!");
}

my $mode = shift(@ARGV);
$mode = '' unless defined $mode;
if    ($mode eq 'setup') { cmd_setup(@ARGV) }
elsif ($mode eq 'read')  { cmd_list(1, @ARGV) }
elsif ($mode eq 'stat')  { cmd_list(0, @ARGV) }
elsif ($mode eq 'write') { cmd_write(@ARGV) }
elsif ($mode eq 'open')  { cmd_open(@ARGV) }
else                     { usage("unknown mode '$mode'") }
