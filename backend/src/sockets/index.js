'use strict';

const { Server } = require('socket.io');
const config = require('../config/env');
const { verifyAuthToken } = require('../utils/tokens');
const { User } = require('../models');

/**
 * Real-time attendance feed.
 *
 * Rooms:
 *   admins            every super_admin / hr_admin — full attendance stream
 *   employee:<id>     a single employee's own events
 *
 * The handshake is authenticated with the same JWT as the REST API, so an
 * anonymous socket can never join the admin room and watch everyone's punches.
 */

let io = null;

function init(httpServer) {
  io = new Server(httpServer, {
    cors: { origin: config.corsOrigins, credentials: true },
    // The attendance feed is small; don't keep dead connections around.
    pingTimeout: 20000,
  });

  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth?.token || socket.handshake.query?.token;
      if (!token) return next(new Error('Authentication required'));

      const payload = verifyAuthToken(token);
      const user = await User.findById(payload.sub).select('name role employee isActive');
      if (!user || !user.isActive) return next(new Error('Account is not active'));

      socket.data.user = {
        id: String(user._id),
        role: user.role,
        name: user.name,
        employee: user.employee ? String(user.employee) : null,
      };
      return next();
    } catch {
      return next(new Error('Invalid session'));
    }
  });

  io.on('connection', (socket) => {
    const { role, employee, id } = socket.data.user;

    if (role === 'super_admin' || role === 'hr_admin') {
      socket.join('admins');
    }
    // Employees subscribe to their own employee record, admins to their user id.
    socket.join(`employee:${employee || id}`);

    socket.emit('connected', { role, rooms: Array.from(socket.rooms) });

    socket.on('disconnect', () => {
      /* rooms are cleaned up by socket.io */
    });
  });

  console.log('[socket] real-time gateway ready');
  return io;
}

function emitToAdmins(event, payload) {
  if (io) io.to('admins').emit(event, payload);
}

function emitToEmployee(employeeId, event, payload) {
  if (io && employeeId) io.to(`employee:${employeeId}`).emit(event, payload);
}

/** Announce a punch to the admin feed and to the employee's own session. */
function broadcastAttendance(event, attendance) {
  const payload = {
    id: String(attendance._id),
    employee: String(attendance.employee),
    employeeId: attendance.employeeId,
    employeeName: attendance.employeeName,
    department: attendance.department,
    date: attendance.date,
    status: attendance.status,
    verificationStatus: attendance.verificationStatus,
    clockInAt: attendance.clockIn?.time || null,
    clockOutAt: attendance.clockOut?.time || null,
    workingMinutes: attendance.workingMinutes,
    at: new Date().toISOString(),
  };
  emitToAdmins(event, payload);
  emitToEmployee(String(attendance.employee), event, payload);
}

module.exports = {
  init,
  getIo: () => io,
  emitToAdmins,
  emitToEmployee,
  broadcastAttendance,
};
