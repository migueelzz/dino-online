const express = require('express');
const http = require('http');
const socketIo = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = socketIo(server);

const PORT = process.env.PORT || 3000;

app.use(express.static(__dirname));

const rooms = {};
const gameLoops = {};
const GAME_TICK_RATE = 60;
const JUMP_VELOCITY = -12;
const GRAVITY = 0.6;
const GAME_WORLD_WIDTH = 1200;
const CACTUS_SCALE = 1.5;

// --- Helper Functions ---
function generateRoomCode() {
    let code = '';
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    do {
        code = '';
        for (let i = 0; i < 5; i++) {
            code += chars.charAt(Math.floor(Math.random() * chars.length));
        }
    } while (rooms[code]);
    return code;
}

function generateSecretCode() {
    return Math.floor(1000 + Math.random() * 9000).toString();
}

function getSanitizedRoomList() {
    const sanitizedRooms = {};
    for (const roomCode in rooms) {
        if (rooms[roomCode]) {
            sanitizedRooms[roomCode] = {
                host: rooms[roomCode].host,
                players: rooms[roomCode].players,
                gameState: rooms[roomCode].gameState,
                isPrivate: rooms[roomCode].isPrivate,
                playerCount: Object.keys(rooms[roomCode].players).length
            };
        }
    }
    return sanitizedRooms;
}

function getRoomCodeBySocketId(socketId) {
    for (const roomCode in rooms) {
        if (rooms[roomCode] && rooms[roomCode].players[socketId]) {
            return roomCode;
        }
    }
    return null;
}

function handlePlayerLeave(socketId) {
    const roomCode = getRoomCodeBySocketId(socketId);
    if (!roomCode || !rooms[roomCode]) return;

    console.log(`${socketId} left room [${roomCode}]`);
    
    const playerSocket = io.sockets.sockets.get(socketId);
    if (playerSocket) {
        playerSocket.leave(roomCode);
    }
    delete rooms[roomCode].players[socketId];

    if (Object.keys(rooms[roomCode].players).length === 0) {
        if (gameLoops[roomCode]) {
            clearInterval(gameLoops[roomCode]);
            delete gameLoops[roomCode];
        }
        delete rooms[roomCode];
        io.emit('roomListUpdate', getSanitizedRoomList());
        console.log(`Room [${roomCode}] is empty and has been closed.`);
        return;
    }

    if (rooms[roomCode].host === socketId) {
        const newHostId = Object.keys(rooms[roomCode].players)[0];
        rooms[roomCode].host = newHostId;
        console.log(`New host for room [${roomCode}] is ${newHostId}`);
    }

    io.to(roomCode).emit('updateLobby', rooms[roomCode]);
    io.emit('roomListUpdate', getSanitizedRoomList());
}

// --- Game Loop ---
function startGameLoop(roomCode) {
    if (!rooms[roomCode]) return;
    const room = rooms[roomCode];
    room.obstacles = [];
    room.gameSpeed = 6;
    room.frameCount = 0;
    room.nextObstacleFrame = 100;
    room.lastDifficultyIncrease = 0;

    let playerIndex = 0;
    const playerStartOffset = 50;
    const playerSpacing = 30;
    for(const playerId in room.players) {
        const player = room.players[playerId];
        player.x = playerStartOffset + (playerIndex * playerSpacing);
        player.y = 0;
        player.velocityY = 0;
        player.isJumping = false;
        player.isDucking = false;
        player.isAlive = true;
        player.action = null;
        player.score = 0;
        playerIndex++;
    }

    const gameLoop = setInterval(() => {
        if (!rooms[roomCode]) {
            clearInterval(gameLoop);
            delete gameLoops[roomCode];
            return;
        }
        
        const currentRoom = rooms[roomCode];
            console.log(`Checking game over condition for room ${roomCode}. Players:`, JSON.stringify(Object.values(currentRoom.players).map(p => ({ isAlive: p.isAlive, nickname: p.nickname }))));
        const allPlayersDead = Object.values(currentRoom.players).every(p => !p.isAlive);
        if (allPlayersDead) {
            console.log(`All players dead in room ${roomCode}. Emitting gameOver.`);
            clearInterval(gameLoop);
            delete gameLoops[roomCode];
            io.to(roomCode).emit('gameOver', { players: currentRoom.players, hostId: currentRoom.host });
            console.log(`Game over in room ${roomCode}.`);
            return;
        }
        
        currentRoom.frameCount++;
        currentRoom.animationFrame = Math.floor(currentRoom.frameCount / 8) % 2;

        const roomScore = Math.floor(currentRoom.frameCount / 5);
        const difficultyLevel = Math.floor(roomScore / 500);
        if (difficultyLevel > currentRoom.lastDifficultyIncrease) {
            currentRoom.gameSpeed += 0.3;
            currentRoom.lastDifficultyIncrease = difficultyLevel;
            console.log(`Room ${roomCode} difficulty increased. Speed: ${currentRoom.gameSpeed.toFixed(2)}`);
        }

        for (const playerId in currentRoom.players) {
            const player = currentRoom.players[playerId];
            if (!player.isAlive) continue;

            player.score++;

            if (player.action === 'jump' && !player.isJumping && !player.isDucking) {
                player.velocityY = JUMP_VELOCITY;
                player.isJumping = true;
            } else if (player.action === 'duck') {
                player.isDucking = true;
            } else if (player.action === 'stand') {
                player.isDucking = false;
            }
            player.action = null;

            if (player.isJumping) {
                player.velocityY += GRAVITY;
                player.y += player.velocityY;
                if (player.y >= 0) {
                    player.y = 0;
                    player.isJumping = false;
                    player.velocityY = 0;
                }
            }
        }
        
        currentRoom.obstacles.forEach(obstacle => { obstacle.x -= currentRoom.gameSpeed; });
        
        if (currentRoom.frameCount >= currentRoom.nextObstacleFrame) {
            const obstacleType = Math.random() < 0.7 || currentRoom.gameSpeed < 7 ? 'cactus' : 'ptero';
            let obstacleWidth, obstacleHeight, yOffset = 0;
            
            if (obstacleType === 'cactus') {
                const size = Math.floor(Math.random() * 3);
                obstacleWidth = (17 + (size * 17)) * CACTUS_SCALE;
                obstacleHeight = 35 * CACTUS_SCALE;
            } else {
                obstacleWidth = 46;
                obstacleHeight = 40;
                const heightOptions = [0, 20, 50];
                yOffset = heightOptions[Math.floor(Math.random() * heightOptions.length)];
            }

            currentRoom.obstacles.push({
                id: Date.now() + Math.random(), type: obstacleType,
                x: GAME_WORLD_WIDTH + 50, width: obstacleWidth,
                height: obstacleHeight, yOffset: yOffset
            });
            currentRoom.nextObstacleFrame = currentRoom.frameCount + Math.floor(Math.random() * 80) + (90 - currentRoom.gameSpeed * 2);
        }

        currentRoom.obstacles = currentRoom.obstacles.filter(o => o.x > -o.width);

        io.to(roomCode).emit('gameStateUpdate', {
            players: currentRoom.players,
            obstacles: currentRoom.obstacles,
            animationFrame: currentRoom.animationFrame,
            gameSpeed: currentRoom.gameSpeed
        });

    }, 1000 / GAME_TICK_RATE);

    gameLoops[roomCode] = gameLoop;
    console.log(`Game loop started for room ${roomCode}`);
}


// --- Socket.IO Connection Handler ---
io.on('connection', (socket) => {
    console.log('A user connected:', socket.id);

    socket.on('getRoomList', () => {
        socket.emit('roomListUpdate', getSanitizedRoomList());
    });

    socket.on('createRoom', ({ isPrivate }) => {
        const roomCode = generateRoomCode();
        const secretCode = isPrivate ? generateSecretCode() : null;
        rooms[roomCode] = { 
            host: socket.id, 
            players: {}, 
            gameState: 'waiting',
            isPrivate,
            secretCode
        };
        socket.join(roomCode);
        rooms[roomCode].players[socket.id] = { isReady: false };
        socket.emit('roomCreated', { roomCode, secretCode });
        socket.emit('requestPlayerSetup');
        io.emit('roomListUpdate', getSanitizedRoomList());
        console.log(`Room [${roomCode}] created by ${socket.id}. Private: ${isPrivate}`);
    });

    socket.on('joinRoom', ({ roomCode, accessCode }) => {
        const upperCaseCode = roomCode.toUpperCase();
        const room = rooms[upperCaseCode];

        if (!room) { return socket.emit('error', 'Sala não encontrada.'); }
        if (Object.keys(room.players).length >= 4) { return socket.emit('error', 'A sala está cheia.'); }
        if (room.isPrivate && room.secretCode !== accessCode) {
            return socket.emit('error', 'Código de acesso incorreto.');
        }

        socket.join(upperCaseCode);
        room.players[socket.id] = { isReady: false };
        io.to(upperCaseCode).emit('updateLobby', room);
        socket.emit('joinedRoom', upperCaseCode, room);
        socket.emit('requestPlayerSetup');
        io.emit('roomListUpdate', getSanitizedRoomList());
        console.log(`${socket.id} joined room [${upperCaseCode}]`);
    });

    socket.on('playerReady', (playerData) => {
        const roomCode = getRoomCodeBySocketId(socket.id);
        if (roomCode && rooms[roomCode].players[socket.id]) {
            rooms[roomCode].players[socket.id] = {
                ...playerData, isReady: true, isAlive: false, score: 0, x: 0, y: 0,
                velocityY: 0, isJumping: false, isDucking: false, action: null
            };
            io.to(roomCode).emit('updateLobby', rooms[roomCode]);
        }
    });
    
    const startGameHandler = () => {
        const roomCode = getRoomCodeBySocketId(socket.id);
        if (roomCode && rooms[roomCode] && rooms[roomCode].host === socket.id) {
            const allPlayersReady = Object.values(rooms[roomCode].players).every(p => p.isReady);
            if (!allPlayersReady) {
                return socket.emit('error', 'Nem todos os jogadores estão prontos.');
            }

            console.log(`Host starting game in room ${roomCode}`);
            rooms[roomCode].gameState = 'starting';
            io.emit('roomListUpdate', getSanitizedRoomList());

            let countdown = 3;
            const cdInterval = setInterval(() => {
                io.to(roomCode).emit('gameStarting', countdown);
                countdown--;
                if (countdown < 0) {
                    clearInterval(cdInterval);
                    io.to(roomCode).emit('gameStarted', rooms[roomCode]);
                    startGameLoop(roomCode);
                }
            }, 1000);
        }
    };

    socket.on('startGameRequest', startGameHandler);
    socket.on('playAgainRequest', startGameHandler);

    socket.on('playerAction', (action) => {
        const roomCode = getRoomCodeBySocketId(socket.id);
        if (roomCode && rooms[roomCode] && rooms[roomCode].players[socket.id] && rooms[roomCode].players[socket.id].isAlive) {
            rooms[roomCode].players[socket.id].action = action;
        }
    });

    socket.on('playerDied', () => {
        const roomCode = getRoomCodeBySocketId(socket.id);
        if (roomCode && rooms[roomCode] && rooms[roomCode].players[socket.id]) {
            rooms[roomCode].players[socket.id].isAlive = false;
        }
    });
    
    socket.on('leaveRoom', () => {
        handlePlayerLeave(socket.id);
        socket.emit('leftRoom');
    });

    socket.on('disconnect', () => {
        console.log('A user disconnected:', socket.id);
        handlePlayerLeave(socket.id);
    });
});

server.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});